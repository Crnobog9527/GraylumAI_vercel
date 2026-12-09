require 'minitest/autorun'
require 'yaml'
require 'open3'
require 'tmpdir'
require 'fileutils'
require 'json'

class CIWorkflowsTest < Minitest::Test
  ROOT = File.expand_path('..', __dir__)
  def setup
    @ci = YAML.safe_load(File.read("#{ROOT}/workflows/ci.yml"))
    @security = YAML.safe_load(File.read("#{ROOT}/workflows/security.yml"))
  end
  GATES = {'lint-check'=>['Lint & Type Check','lint-and-type'], 'typecheck'=>['TypeScript Check','lint-and-type'],
           'security-unit-tests'=>['Security Unit Tests',{'WORK_RESULT'=>'test','CONTRACTS_RESULT'=>'ci-contracts',
                                                          'LEDGER_RESULT'=>'migration-ledger'}],
           'build'=>['Build Check','build-and-e2e'], 'security-e2e-tests'=>['Security E2E Tests','build-and-e2e']}.freeze
  # Unit Tests is the one gate that may accept a skipped worker (the two database jobs, only when the scope job says so), so it has its own truth table.
  UNIT_GATE = {'WORK_RESULT'=>'test','INTEGRATION_RESULT'=>'integration','DB_SUITES_RESULT'=>'db-suites','CONTRACTS_RESULT'=>'ci-contracts',
               'LEDGER_RESULT'=>'migration-ledger','SCOPE_RESULT'=>'scope'}.freeze
  INTEGRATION_RUNS = ['node packages/db/tests/v3/run-workbench.mjs --runtime-only --with-staging-schema --without-app --schema-from-files',
                      'node packages/db/tests/run-db-baseline-replay.mjs --ci --after packages/db/tests/baseline/credit-guard-paths.sql,packages/db/tests/pay-common/purchase-admission.sql,packages/db/tests/pay-common/checkout-persistence.sql,packages/db/tests/pay-common/catalog-write.sql,packages/db/tests/pay-common/membership-facts.sql,packages/db/tests/pay-common/invoice-grant.sql,packages/db/tests/pay-common/annual-grant.sql,packages/db/tests/pay-common/upgrade.sql,packages/db/tests/pay-common/invoice-lifecycle.sql,packages/db/tests/runtime-view-perf/fixture.sql,packages/db/tests/content-erasure/fixture.sql'].freeze
  INTEGRATION_SHARDS = {1 => [INTEGRATION_RUNS[1]], 2 => [INTEGRATION_RUNS[0]]}.freeze
  def test_browser_install_uses_the_same_monitored_command_in_both_workers
    %w[build-and-e2e sim-e2e].each do |worker|
      steps = @ci.fetch('jobs').fetch(worker).fetch('steps').select { |step| step['name'] == 'Install Playwright browser' }
      assert_equal ['node scripts/install-playwright-ci.mjs'], steps.map { |step| step.fetch('run') }
      refute steps.first.key?('if')
      refute steps.first.key?('continue-on-error')
    end
  end
  def test_required_context_names_unique
    names = [@ci, @security].flat_map { |w| w.fetch('jobs').values.map { |j| j.fetch('name') } }
    (GATES.values.map(&:first) + ['Unit Tests','Dependency Audit','Code Security Scan','Workflow Policy Check','Secret Scan']).each do |name|
      assert_equal 1, names.count(name), name
    end
  end
  def test_gate_real_shell_truth_table_and_needs_contract
    GATES.each do |id, (name, workers)|
      workers = {'WORK_RESULT'=>workers} if workers.is_a?(String)
      job=@ci.fetch('jobs').fetch(id)
      assert_equal name, job.fetch('name'); assert_equal 'always()', job.fetch('if')
      assert_equal workers.values, job.fetch('needs')
      assert_equal 1, job.fetch('steps').length
      step=job['steps'].first
      assert_equal(workers.transform_values { |worker| "${{ needs.#{worker}.result }}" }, step.fetch('env'))
      results = ['success', 'failure', 'cancelled', 'skipped', '', 'invalid']
      results.product(*Array.new(workers.length - 1, results)).each do |combination|
        env = workers.keys.zip(combination).to_h
        _,_,status=Open3.capture3(env,'bash','-c',step.fetch('run'))
        assert_equal combination.all?('success'),status.success?,"#{id}: #{env.inspect}"
      end
      workers.each_value do |worker|
        work=@ci['jobs'].fetch(worker)
        refute work.key?('needs')
        refute work.key?('if')
        refute work.key?('continue-on-error')
      end
    end
  end
  RESULTS = ['success', 'failure', 'cancelled', 'skipped', '', 'invalid'].freeze
  def unit_gate_passes?(step, env)
    _, _, status = Open3.capture3(env, 'bash', '-c', step.fetch('run'))
    status.success?
  end
  # Owner 2026-11-01: only pull requests whose files are all on the allow-list skip the two database jobs. The gate must accept
  # exactly that skip and still go red for every failed, cancelled or unexplained one.
  def test_unit_tests_gate_accepts_only_the_scope_approved_skip
    job = @ci.fetch('jobs').fetch('unit-check')
    assert_equal 'Unit Tests', job.fetch('name'); assert_equal 'always()', job.fetch('if')
    assert_equal UNIT_GATE.values, job.fetch('needs')
    assert_equal 1, job.fetch('steps').length
    step = job.fetch('steps').first
    assert_equal UNIT_GATE.transform_values { |worker| "${{ needs.#{worker}.result }}" }.merge('SCOPE_FULL'=>'${{ needs.scope.outputs.full }}'), step.fetch('env')
    base = {'WORK_RESULT'=>'success','INTEGRATION_RESULT'=>'success','DB_SUITES_RESULT'=>'success','CONTRACTS_RESULT'=>'success',
            'LEDGER_RESULT'=>'success','SCOPE_RESULT'=>'success','SCOPE_FULL'=>'true'}
    assert unit_gate_passes?(step, base)
    # The three always-required workers and the scope job itself: nothing but success passes, whatever the scope says.
    %w[WORK_RESULT CONTRACTS_RESULT LEDGER_RESULT SCOPE_RESULT].each do |key|
      RESULTS.each do |result|
        %w[true false].each do |full|
          assert_equal result == 'success', unit_gate_passes?(step, base.merge(key=>result, 'SCOPE_FULL'=>full)), "#{key}=#{result} full=#{full}"
        end
      end
    end
    # The two database jobs: success always passes; skipped passes only when scope succeeded and said "false".
    RESULTS.product(RESULTS, RESULTS, ['true', 'false', '', 'invalid']).each do |integration, db_suites, scope, full|
      env = base.merge('INTEGRATION_RESULT'=>integration, 'DB_SUITES_RESULT'=>db_suites, 'SCOPE_RESULT'=>scope, 'SCOPE_FULL'=>full)
      allowed_skip = scope == 'success' && full == 'false'
      ok = ->(result) { result == 'success' || (result == 'skipped' && allowed_skip) }
      expected = scope == 'success' && ok.call(integration) && ok.call(db_suites)
      assert_equal expected, unit_gate_passes?(step, env), env.inspect
    end
    UNIT_GATE.each_value do |worker|
      work = @ci.fetch('jobs').fetch(worker)
      refute work.key?('continue-on-error')
    end
  end
  def test_scope_job_gates_exactly_the_two_database_jobs_and_the_simulated_tests
    jobs = @ci.fetch('jobs')
    scope = jobs.fetch('scope')
    assert_equal 'Decide test scope', scope.fetch('name')
    refute scope.key?('needs'); refute scope.key?('if'); refute scope.key?('continue-on-error'); refute scope.key?('env')
    assert_equal({'full'=>'${{ steps.scope.outputs.full }}','docs_only'=>'${{ steps.scope.outputs.docs_only }}'}, scope.fetch('outputs'))
    assert_equal({'contents'=>'read'}, scope.fetch('permissions'))
    checkout = scope.fetch('steps').first
    assert_equal 0, checkout.fetch('with').fetch('fetch-depth')
    assert_equal false, checkout.fetch('with').fetch('persist-credentials')
    decide = scope.fetch('steps').find { |step| step['id'] == 'scope' }
    assert_equal 'node scripts/ci-test-scope.mjs', decide.fetch('run')
    refute decide.key?('if'); refute decide.key?('env')
    %w[integration db-suites].each do |id|
      assert_equal ['scope'], jobs.fetch(id).fetch('needs'), id
      assert_equal "needs.scope.outputs.full == 'true'", jobs.fetch(id).fetch('if'), id
    end
    # The simulated-model browser tests (not a required check) skip for a documentation-only pull request, and for nothing else.
    sim = jobs.fetch('sim-e2e')
    assert_equal ['scope'], sim.fetch('needs')
    assert_equal "needs.scope.outputs.docs_only != 'true'", sim.fetch('if')
    # CI-SPEED (Owner 2026-11-28): the simulated tests run as five parallel parts. Every journey runs exactly once: three parts hold the spec
    # files (each file in exactly one of them, the warm-up file in all three) and skip the two provider-deadline journeys, the other two run one
    # each of those two (plus the warm-up) by title. No part may be skipped or tolerate failure, and no step may carry a condition.
    strat = sim.fetch('strategy')
    assert_equal false, strat.fetch('fail-fast')
    assert_equal ['include'], strat.fetch('matrix').keys
    parts = strat.fetch('matrix').fetch('include')
    assert_equal %w[journeys-a journeys-b journeys-c provider-deadline-headers provider-deadline-silent], parts.map { |part| part.fetch('part') }
    refute sim.key?('continue-on-error')
    slow = 'provider timeout after its headers|provider silent until the deadline'
    runs = sim.fetch('steps').select { |step| step.fetch('run', '').include?('scripts/e2e-sim/run.mjs') }
    assert_equal 1, runs.length
    assert_equal "node scripts/e2e-sim/run.mjs ${{ matrix.args }}", runs[0].fetch('run').strip
    refute runs[0].key?('if')
    refute runs[0].key?('continue-on-error')
    sim.fetch('steps').each { |step| refute step.key?('if') unless step.fetch('name', '').start_with?('Upload failed') }
    dir = "#{ROOT}/../apps/web/tests/e2e/sim"
    specs = Dir.children(dir).select { |name| name.end_with?('.spec.ts') }.sort
    assert_includes specs, '00-warmup.spec.ts'
    listed = parts.first(3).map { |part| part.fetch('args').scan(/\S+\.spec\.ts/) }
    parts.first(3).each { |part| assert_includes part.fetch('args'), "--grep-invert '#{slow}' " }
    listed.each { |files| assert_equal files.uniq, files; assert_includes files, '00-warmup.spec.ts' }
    others = specs - ['00-warmup.spec.ts']
    assert_equal others, (listed.flatten - ['00-warmup.spec.ts']).sort, 'every spec file must be in exactly one journey part'
    assert_equal specs.length > 0, true
    assert_equal "--grep 'warm-up: compile the routes|provider timeout after its headers'", parts[3].fetch('args')
    assert_equal "--grep 'warm-up: compile the routes|provider silent until the deadline'", parts[4].fetch('args')
    assert_equal slow, 'provider timeout after its headers|provider silent until the deadline'
    spec = File.read("#{dir}/02-failures.spec.ts")
    ['provider timeout after its headers', 'provider silent until the deadline'].each { |title| assert_includes spec, "'#{title}" }
    assert_includes listed.flatten, '02-failures.spec.ts'
    assert_includes File.read("#{dir}/00-warmup.spec.ts"), "'warm-up: compile the routes"
    # Every other job runs unconditionally: the skip covers the two database jobs and, for documentation only, the simulated tests.
    gated = %w[integration db-suites sim-e2e unit-check lint-check typecheck security-unit-tests build security-e2e-tests]
    (jobs.keys - gated).each do |id|
      refute jobs.fetch(id).key?('if'), id
      refute jobs.fetch(id).key?('needs'), id
    end
  end
  # Owner 2026-11-01: the suites the pull request CI excludes run every night, outside the required checks.
  # GitHub fires schedule / workflow_dispatch only from the default branch (main), so the run is triggered by pushes to staging instead.
  def test_excluded_suites_run_on_pushes_to_staging_only_and_are_never_a_required_check
    nightly = YAML.safe_load(File.read("#{ROOT}/workflows/nightly-db-suites.yml"))
    events = nightly['on'] || nightly[true]
    assert_equal ['push'], events.keys
    assert_equal({'branches'=>['staging']}, events.fetch('push'))
    assert_equal({'group'=>'excluded-db-suites','cancel-in-progress'=>true}, nightly.fetch('concurrency'))
    assert_equal({'contents'=>'read'}, nightly.fetch('permissions'))
    job = nightly.fetch('jobs').fetch('excluded-suites')
    required = GATES.values.map(&:first) + ['Unit Tests','Dependency Audit','Code Security Scan','Workflow Policy Check','Secret Scan']
    refute_includes required, job.fetch('name').sub(/ \(.*\)\z/, '')
    assert_equal({'contents'=>'read'}, job.fetch('permissions'))
    assert_equal false, job.fetch('strategy').fetch('fail-fast')
    shards = job.fetch('strategy').fetch('matrix').fetch('shard')
    assert_equal (1..shards.length).to_a, shards
    assert_operator job.fetch('timeout-minutes'), :<=, 60
    runs = job.fetch('steps').map { |step| step['run'] }.compact
    assert_equal 1, runs.count("env -u CI node packages/db/tests/run-local-suites.mjs --local-only --excluded --shard ${{ matrix.shard }}/#{shards.length}")
    job.fetch('steps').each do |step|
      refute step.key?('continue-on-error'), step['name']
      refute step.key?('env'), step['name']
    end
    refute nightly.key?('secrets')
    ci_runs = @ci.fetch('jobs').values.flat_map { |j| j['steps'].map { |step| step['run'] }.compact }
    refute ci_runs.any? { |run| run.include?('--excluded') }, 'pull request CI must not run the excluded list'
  end
  def test_a_newer_push_to_the_same_pull_request_cancels_the_older_run_but_a_push_to_a_branch_never_does
    concurrency = @ci.fetch('concurrency')
    assert_equal "${{ github.event_name == 'pull_request' }}", concurrency.fetch('cancel-in-progress')
    assert_includes concurrency.fetch('group'), "github.event.pull_request.number"
    assert_includes concurrency.fetch('group'), 'github.sha'
  end
  def test_integration_worker_runs_billing_and_recovery_without_secrets
    steps = @ci.fetch('jobs').fetch('integration').fetch('steps')
    runs = steps.map { |step| step['run'] }.compact
    INTEGRATION_RUNS.each { |command| assert_equal 1, runs.count(command), command }
    # Two shards: every command runs in exactly one of them, and the only step condition allowed is that shard test.
    job = @ci.fetch('jobs').fetch('integration')
    assert_equal false, job.fetch('strategy').fetch('fail-fast')
    assert_equal [1, 2], job.fetch('strategy').fetch('matrix').fetch('shard')
    assert_operator job.fetch('timeout-minutes'), :<=, 30
    INTEGRATION_SHARDS.each do |shard, commands|
      commands.each do |command|
        step = steps.find { |candidate| candidate['run'] == command }
        assert_equal "matrix.shard == #{shard}", step.fetch('if'), command
      end
    end
    assert_equal INTEGRATION_RUNS.sort, INTEGRATION_SHARDS.values.flatten.sort
    assert_operator runs.index('pnpm install --frozen-lockfile'), :<, runs.index(INTEGRATION_RUNS.first)
    pull = steps.index { |step| step['name'] == 'Pull pinned service images' }
    refute_nil pull
    INTEGRATION_RUNS.each { |command| assert_operator pull, :<, steps.index { |step| step['run'] == command }, command }
    assert_includes steps[pull]['run'], 'packages/db/tests/v3/images.mjs'
    steps.each do |step|
      refute step.key?('if'), step['name'] unless INTEGRATION_RUNS.include?(step['run'])
      refute step.key?('continue-on-error'), step['name']
      refute step.key?('env'), step['name']
    end
    images = File.read(File.expand_path('../packages/db/tests/v3/images.mjs', ROOT), encoding: 'UTF-8')
    exports = images.scan(/^export const \w+ = "([^"]*)";$/).flatten
    assert_equal 3, exports.length
    exports.each { |image| assert_match(/\A[^"@\s]+@sha256:[0-9a-f]{64}\z/, image) }
    %w[v3/run-workbench.mjs v3/run-local.mjs run-db-baseline-replay.mjs].each do |runner|
      source = File.read(File.expand_path("../packages/db/tests/#{runner}", ROOT), encoding: "UTF-8")
      refute_match(/postgres:\d|postgrest:v|gotrue:v/, source, runner)
    end
  end
  def test_db_suites_worker_runs_every_shard_after_images_without_secrets
    job = @ci.fetch('jobs').fetch('db-suites')
    assert_equal false, job.fetch('strategy').fetch('fail-fast')
    shards = job.fetch('strategy').fetch('matrix').fetch('shard')
    assert_equal (1..shards.length).to_a, shards
    assert_operator job.fetch('timeout-minutes'), :<=, 30
    steps = job.fetch('steps')
    runs = steps.map { |step| step['run'] }.compact
    command = "node packages/db/tests/run-local-suites.mjs --ci --shard ${{ matrix.shard }}/#{shards.length}"
    assert_equal 1, runs.count(command)
    pull = steps.index { |step| step['name'] == 'Pull pinned service images' }
    refute_nil pull
    assert_operator pull, :<, steps.index { |step| step['run'] == command }
    # Six shards. The turn-budget check does not depend on the shard's suites, so it runs once, in shard 1; it is the only step
    # with a condition, and the Unit Tests gate (tested above) still needs this whole job to succeed.
    assert_equal 6, shards.length
    budget = steps.select { |step| step['run'] == 'node scripts/check-turn-budget.mjs --ci' }
    assert_equal 1, budget.length
    assert_equal 'matrix.shard == 1', budget.first.fetch('if')
    steps.each do |step|
      refute step.key?('if'), step['name'] unless step.equal?(budget.first)
      refute step.key?('continue-on-error'), step['name']
      refute step.key?('env'), step['name']
    end
    refute @ci.fetch('jobs').fetch('integration').fetch('steps').any? { |step| step['run'].to_s.include?('run-local-suites') }
  end
  def test_scans_always_and_no_event_path_filters
    %w[audit workflow-policy secret-scan code-scan].each do |id|
      job=@security['jobs'].fetch(id); refute job.key?('if'); refute job.key?('needs')
    end
    [@ci,@security].each do |workflow|
      events=workflow['on'] || workflow[true]
      %w[pull_request push].each do |event|
        # No type list anywhere: the default pull_request types, so a draft runs the same CI as a ready pull request (Owner 2026-11-03).
        assert_equal ['branches'], events.fetch(event).keys
        assert_includes events[event]['branches'], 'staging'
      end
      assert_equal [{'cron'=>'0 9 * * 1'}], events.fetch('schedule')
    end
  end
  def test_expensive_commands_not_duplicated_and_regressions_retained
    runs=[@ci,@security].flat_map { |w| w['jobs'].values.flat_map { |j| j['steps'].map { |s| s['run'] }.compact } }
    %w[pnpm\ build pnpm\ --filter\ web\ typecheck pnpm\ test:api].each { |command| assert_equal 1,runs.count(command),command }
    refute_includes runs, 'pnpm --filter @repo/api test:run'
    %w[pay-1-frontend proxy-hostname safeguards].each do |suite|
      assert_includes runs, "pnpm test:ci:#{suite}"
    end
    assert_includes runs, 'pnpm --filter web exec vitest run src/app/api/cron/billing-reconcile/route.test.ts'
    web_command = 'pnpm --filter web test:unit'
    assert_equal 1, runs.count(web_command)
    web_scripts = JSON.parse(File.read(File.expand_path('../apps/web/package.json', ROOT))).fetch('scripts')
    assert_equal 'vitest run --config vitest.config.ts', web_scripts.fetch('test:unit')
    browser_steps = @ci.fetch('jobs').fetch('build-and-e2e').fetch('steps')
    browser_install = browser_steps.index { |step| step['name'] == 'Install Playwright browser' }
    web_test = browser_steps.index { |step| step['run'] == web_command }
    refute_nil browser_install
    refute_nil web_test
    assert_equal 'https://app.graylum.com', browser_steps[web_test].fetch('env').fetch('NEXT_PUBLIC_AUTH_APP_URL')
    assert_operator browser_install, :<, web_test
    assert_operator web_test, :<, browser_steps.index { |step| step['name'] == 'Build application' }
    %w[auth-bootstrap checkout-cancellation skill-runtime year-calendar refund-race billing-cron].each do |suite|
      refute_includes runs, "pnpm test:ci:#{suite}"
    end
    # The only scoping job allowed is the Owner-approved one (2026-11-01), which gates just the two database jobs: test_scope_job_gates_exactly_the_two_database_jobs.
    assert_equal 1, runs.count('node scripts/check-code-size.mjs')
    lint_runs = @ci['jobs']['lint-and-type']['steps'].map { |step| step['run'] }
    assert_includes lint_runs, 'node scripts/check-code-size.mjs'
    ['pnpm --filter web lint', 'pnpm --filter @repo/api lint', 'pnpm --filter @repo/api typecheck',
     'node scripts/check-api-type-baseline.mjs'].each do |command|
      assert_equal 1, runs.count(command), command
      assert_includes lint_runs, command
    end
    steps = @ci['jobs']['test']['steps']
    safeguards = steps.find { |step| step['run'] == 'pnpm test:ci:safeguards' }
    assert_equal 'CI safeguards — migration ledger and database baseline', safeguards.fetch('name')
    refute_nil steps.index { |step| step['run'] == 'pnpm install --frozen-lockfile' }
    # The contract worker runs before, and without, any dependency install.
    contract_steps = @ci['jobs']['ci-contracts']['steps']
    contract_runs = runs.select { |run| run == 'ruby .github/scripts/test-ci-workflows.rb' }
    assert_equal 1, contract_runs.length
    assert_includes contract_steps.map { |step| step['run'] }, 'ruby .github/scripts/test-ci-workflows.rb'
    contract_steps.each do |step|
      refute_includes step['run'].to_s, 'pnpm', step['name']
      refute step.key?('if'), step['name']
      refute step.key?('continue-on-error'), step['name']
    end
    assert_equal 'true', @ci['jobs']['build-and-e2e']['env']['SECURITY_E2E_LOCAL_ONLY']
    assert_equal 'false', @ci['jobs']['build-and-e2e']['env']['E2E_ALLOW_DATABASE_FIXTURES']
  end
  def test_build_cache_is_scoped_and_never_substitutes_for_checks
    steps = @ci.fetch('jobs').fetch('build-and-e2e').fetch('steps')
    cache = steps.find { |step| step['name'] == 'Cache Next.js build state' }
    assert_equal 'apps/web/.next/cache', cache.fetch('with').fetch('path')
    assert_includes cache.fetch('uses'), 'actions/cache/restore@'
    prefix = cache['with'].fetch('key')
    assert prefix.start_with?('secretless-next-v2-')
    refute cache['with'].key?('restore-keys')
    refute_includes prefix, 'github.sha'
    save = steps.find { |step| step['name'] == 'Save bounded Next.js build state' }
    assert_includes save.fetch('uses'), 'actions/cache/save@'
    assert_equal 'apps/web/.next/cache', save.fetch('with').fetch('path')
    assert_equal "${{ steps.next-cache.outputs.cache-primary-key }}", save['with'].fetch('key')
    assert_equal "steps.next-cache-size.outputs.save == 'true'", save.fetch('if')
    assert_operator steps.index(save), :>, steps.index { |step| step['name'] == 'Run transitional secretless Security E2E' }
    %w[runner.os runner.arch steps.build-node.outputs.node-version steps.cache-scope.outputs.workflow steps.cache-scope.outputs.ref].each do |scope|
      assert_includes prefix, "${{ #{scope} }}"
    end
    %w[pnpm-lock.yaml pnpm-workspace.yaml package.json apps/*/package.json packages/*/package.json apps/*/tsconfig*.json packages/tsconfig/*.json apps/web/next.config.* apps/web/postcss.config.* turbo.json].each do |input|
      assert_includes prefix, "'#{input}'"
    end
    ['Build application', 'Run transitional secretless Security E2E'].each do |name|
      step = steps.find { |item| item['name'] == name }
      refute_nil step
      refute step.key?('if'), "#{name} must execute even on a cache hit"
      refute step.key?('continue-on-error')
    end
    # Execute the actual scope script with shell metacharacters as input data.
    scope = steps.find { |step| step['id'] == 'cache-scope' }.fetch('run')
    Dir.mktmpdir('cache-scope-') do |dir|
      FileUtils.mkdir_p("#{dir}/.github/workflows")
      workflow = "#{dir}/.github/workflows/ci.yml"
      File.write(workflow, 'config-one')
      run_scope = lambda do |ref|
        output = "#{dir}/output"
        File.write(output, '')
        out, err, status = Open3.capture3({'GITHUB_REF'=>ref, 'GITHUB_OUTPUT'=>output}, 'bash', '-c', scope, chdir: dir)
        assert status.success?, out + err
        File.read(output).lines.to_h { |line| line.strip.split('=', 2) }
      end
      first = run_scope.call('refs/pull/428/merge')
      assert_equal first, run_scope.call('refs/pull/428/merge')
      other = run_scope.call('refs/pull/429/merge')
      refute_equal first['ref'], other['ref']
      assert_equal first['workflow'], other['workflow']
      File.write(workflow, 'config-two')
      refute_equal first['workflow'], run_scope.call('refs/pull/428/merge')['workflow']
      malicious = run_scope.call('refs/heads/$(touch injected); branch')
      assert_match(/\A[0-9a-f]{64}\z/, malicious['ref'])
      refute File.exist?("#{dir}/injected")
    end
  end

  def test_store_cache_never_replaces_frozen_install
    %w[lint-and-type test build-and-e2e integration db-suites].each do |id|
      steps = @ci.fetch('jobs').fetch(id).fetch('steps')
      pnpm = steps.index { |step| step['name'] == 'Setup pnpm' }
      node = steps.index { |step| step['name'] == 'Setup Node.js' }
      install = steps.index { |step| step['run'] == 'pnpm install --frozen-lockfile' }
      assert_operator pnpm, :<, node
      assert_operator node, :<, install
      assert_equal 'pnpm', steps[node].fetch('with').fetch('cache')
      refute steps[install].key?('if')
    end
    steps = @security.fetch('jobs').fetch('audit').fetch('steps')
    refute steps.any? { |step| step['run'].to_s.include?('pnpm install') }
    audit = steps.find { |step| step['name'] == 'Run security audit' }
    assert_equal 'pnpm audit --audit-level high', audit.fetch('run')
    assert_equal '${{ runner.temp }}/graylum-pnpm-audit', audit.fetch('working-directory')
    refute audit.key?('if')
    assert_equal false, steps.find { |step| step['name'] == 'Setup Node.js' }.fetch('with').fetch('package-manager-cache')
    assert_equal '11.13.0', steps.find { |step| step['name'] == 'Setup audit-compatible pnpm' }.fetch('with').fetch('version')
  end

  def test_build_cache_size_limit_executes_both_branches
    steps = @ci.fetch('jobs').fetch('build-and-e2e').fetch('steps')
    step = steps.find { |item| item['name'] == 'Check build cache size' }
    assert_equal "steps.next-cache.outputs.cache-hit != 'true'", step.fetch('if')
    Dir.mktmpdir('cache-size-') do |dir|
      File.write("#{dir}/du", "#!/bin/sh\nprintf '%s\tapps/web/.next/cache\n' \"$TEST_KIB\"\n")
      FileUtils.chmod(0755, "#{dir}/du")
      {'0'=>'true', '1048576'=>'true', '1048577'=>'false'}.each do |kib, expected|
        output = "#{dir}/output"
        File.write(output, '')
        env = {'PATH'=>"#{dir}:#{ENV.fetch('PATH')}", 'GITHUB_OUTPUT'=>output, 'TEST_KIB'=>kib}
        out, err, status = Open3.capture3(env, 'bash', '-c', step.fetch('run'))
        assert status.success?, out + err
        assert_equal "save=#{expected}\n", File.read(output)
      end
    end
  end

  # MAINT-P1: the digest-pinned service images are cached as archives. A cache never skips a check: the job still
  # loads or pulls all three images (same bounded retry on a miss) before any suite runs, and nothing is conditional.
  def test_pinned_service_images_cache_never_changes_what_is_tested
    repository = File.expand_path('..', ROOT)
    images = File.read("#{repository}/packages/db/tests/v3/images.mjs", encoding: 'UTF-8').scan(/^export const \w+ = "([^"]*)";$/).flatten
    %w[integration db-suites].each do |id|
      steps = @ci.fetch('jobs').fetch(id).fetch('steps')
      key = steps.index { |step| step['id'] == 'service-images' }
      cache = steps.index { |step| step['id'] == 'service-images-cache' }
      pull = steps.index { |step| step['name'] == 'Pull pinned service images' }
      refute_nil key; refute_nil cache; refute_nil pull
      assert_operator key, :<, cache
      assert_operator cache, :<, pull
      assert_match(/\Aactions\/cache@[0-9a-f]{40}\z/, steps[cache].fetch("uses"))
      assert_equal '${{ runner.temp }}/service-images', steps[cache].fetch('with').fetch('path')
      assert_equal 'service-images-v1-${{ runner.os }}-${{ runner.arch }}-${{ steps.service-images.outputs.key }}', steps[cache].fetch('with').fetch('key')
      refute steps[cache].fetch('with').key?('restore-keys'), 'only the exact digest key may restore images'
      assert_includes steps[key].fetch('run'), 'packages/db/tests/v3/images.mjs'
      assert_includes steps[pull].fetch('run'), 'for attempt in 1 2 3 4 5'
      assert_includes steps[pull].fetch('run'), 'docker pull --quiet "$image"'
    end
    steps = @ci.fetch('jobs').fetch('integration').fetch('steps')
    key_step = steps.find { |step| step['id'] == 'service-images' }
    pull_step = steps.find { |step| step['name'] == 'Pull pinned service images' }
    Dir.mktmpdir('service-images-') do |dir|
      out, err, status = Open3.capture3({'GITHUB_OUTPUT'=>"#{dir}/output"}, 'bash', '-c', key_step.fetch('run'), chdir: repository)
      assert status.success?, out + err
      assert_match(/\Akey=[0-9a-f]{64}\n\z/, File.read("#{dir}/output"))
      # Fake docker: records every call; behavior is chosen per case.
      bin = "#{dir}/bin"; FileUtils.mkdir_p(bin)
      File.write("#{bin}/docker", <<~SH)
        #!/bin/sh
        echo "$*" >> "$LOG"
        case "$1" in
          load) [ "$LOAD_OK" = 1 ] && exit 0 || exit 1 ;;
          image) [ "$INSPECT_OK" = 1 ] && exit 0 || exit 1 ;;
          pull) [ "$PULL_OK" = 1 ] && exit 0 || exit 1 ;;
          save) shift; [ "$1" = --output ] && printf archive > "$2"; exit 0 ;;
        esac
      SH
      File.write("#{bin}/sleep", "#!/bin/sh\nexit 0\n")
      FileUtils.chmod(0755, ["#{bin}/docker", "#{bin}/sleep"])
      run = lambda do |cached, load_ok, inspect_ok, pull_ok|
        temp = "#{dir}/temp#{rand(1_000_000)}"; FileUtils.mkdir_p("#{temp}/service-images")
        3.times { |n| File.write("#{temp}/service-images/#{n + 1}.tar", 'cached') } if cached
        log = "#{temp}/log"
        env = {'PATH'=>"#{bin}:#{ENV.fetch('PATH')}", 'RUNNER_TEMP'=>temp, 'LOG'=>log,
               'LOAD_OK'=>load_ok, 'INSPECT_OK'=>inspect_ok, 'PULL_OK'=>pull_ok}
        out, err, status = Open3.capture3(env, 'bash', '-c', pull_step.fetch('run'), chdir: repository)
        [status.success?, File.exist?(log) ? File.readlines(log).map(&:strip) : [], out + err, temp]
      end
      # Cache hit whose images resolve by digest: loaded, never pulled, nothing saved.
      ok, calls, = run.call(true, '1', '1', '0')
      assert ok
      assert_equal 3, calls.count { |c| c.start_with?('load ') }
      assert_empty calls.select { |c| c.start_with?('pull ') || c.start_with?('save ') }
      # Cache hit whose images do not resolve by digest: pulled with the original path, then saved again.
      ok, calls, = run.call(true, '1', '0', '1')
      assert ok
      images.each { |image| assert_includes calls, "pull --quiet #{image}" }
      assert_equal 3, calls.count { |c| c.start_with?('save ') }
      # Miss: every digest-pinned image is pulled and archived.
      ok, calls, _, temp = run.call(false, '0', '0', '1')
      assert ok
      images.each { |image| assert_includes calls, "pull --quiet #{image}" }
      assert_equal 3, Dir["#{temp}/service-images/*.tar"].length
      # A registry that never answers still fails the job after five tries per image: nothing is skipped.
      ok, calls, out, = run.call(false, '0', '0', '0')
      refute ok
      assert_equal 5, calls.count { |c| c.start_with?('pull ') }
      assert_includes out, 'Failed to pull'
    end
  end


  def test_migration_ledger_runs_in_its_own_unskippable_worker
    ledger = 'CI safeguard — check migration ledger'
    jobs = @ci.fetch('jobs')
    owners = jobs.select { |_, job| job.fetch('steps').any? { |step| step['name'] == ledger } }.keys
    assert_equal ['migration-ledger'], owners
    steps = jobs.fetch('migration-ledger').fetch('steps')
    assert_equal 0, steps.find { |step| step['name'] == 'Checkout' }.fetch('with').fetch('fetch-depth')
    steps.each do |step|
      refute step.key?('if'), step['name']
      refute step.key?('continue-on-error'), step['name']
    end
  end

  def test_scheduled_migration_step_executes_trusted_checker_and_rejects_damage
    # Execute the actual workflow shell, not a reimplementation of its routing.
    step = @ci.fetch('jobs').fetch('migration-ledger').fetch('steps').find { |s| s['name'] == 'CI safeguard — check migration ledger' }
    repository = File.expand_path('..', ROOT)
    Dir.mktmpdir('ci-schedule-ledger-') do |dir|
      checkout = File.join(dir, 'checkout')
      out, err, status = Open3.capture3('git', 'clone', '--quiet', '--no-hardlinks', '--local', repository, checkout)
      assert status.success?, out + err
      sha, _, status = Open3.capture3('git', '-C', checkout, 'rev-parse', 'HEAD')
      assert status.success?
      event = File.join(dir, 'event.json')
      File.write(event, '{}')
      env = {'GITHUB_EVENT_NAME'=>'schedule', 'GITHUB_EVENT_PATH'=>event,
             'GITHUB_SHA'=>sha.strip, 'RUNNER_TEMP'=>dir}
      out, err, status = Open3.capture3(env, 'bash', '-c', step.fetch('run'), chdir: checkout)
      assert status.success?, out + err
      assert_includes out, 'Migration ledger check passed.'
      migration = Dir[File.join(checkout, 'packages/db/migrations/*.sql')].sort.first
      File.open(migration, 'a') { |f| f.puts "\n-- unexpected migration mutation" }
      out, err, status = Open3.capture3(env, 'bash', '-c', step.fetch('run'), chdir: checkout)
      refute status.success?, out + err
      assert_includes err, 'Base-existing migration differs from exact base'
    end
  end

end
