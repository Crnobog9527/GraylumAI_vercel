/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
export const questions = [
  { field: 'goal', label: '想得到的结果', ask: '做这个账号，你最希望得到什么？', again: '半年后，你想看到什么变化？',
    options: ['给生意带客户', '做成主业', '先试试看'] },
  { field: 'niche', label: '赛道与内容', ask: '你想做什么内容？', again: '你能给别人展示什么手艺或经验？',
    options: ['生日和祝寿蛋糕', '家庭烘焙'] },
  { field: 'audience', label: '受众', ask: '你希望哪些人看到？', again: '谁会在什么情况下需要你？',
    options: ['湾区办庆典的家庭', '刚开始学烘焙的人'] },
  { field: 'platform', label: '主平台', ask: '第一站选哪个平台？', again: '这个示例账号先在哪个平台试四周？',
    options: ['Instagram'] },
  { field: 'benchmark', label: '对标账号', ask: '想参考哪一类账号？', again: '你更想看同行，还是相邻品类？',
    options: ['本地同行', '外地同类博主', '相邻品类'] },
  { field: 'resources', label: '时间、预算与限制', ask: '你能投入多少时间和预算？可以多选。',
    again: '每周能花几小时，愿不愿意出镜，预算多少？', options: ['每周 3–6 小时', '不露脸', '暂不花钱'] },
  { field: 'assets', label: '已有条件', ask: '你手上已经有什么？', again: '手艺、客户、设备或现成内容都算。',
    options: ['有熟客和基本设备', '从零开始'] },
] as const;
