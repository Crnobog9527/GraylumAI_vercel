import type { Metadata } from "next";
import { MiSansFont } from "@/components/misans-font";
import { WORKSPACE_OPENING_SCRIPT } from "@/trpc/workspace-opening";
import Provider from "@/trpc/provider";
import { getPublicSiteSettings } from "@/lib/public-site";
import { Toaster } from "@/components/ui/sonner";
import { JsonLd } from "@/components/seo/JsonLd";
import { SiteAnalytics } from "@/components/analytics/SiteAnalytics";
import { EntryReplyLanguage } from "@/hooks/use-entry-reply-language";
import { NOINDEX_ROBOTS } from "@/lib/seo/metadata";
import { SITE_LOCALES, type SiteLocale } from "@/lib/seo/site";
import { organizationJsonLd, websiteJsonLd } from "@/lib/seo/structured-data";
import { resolveSupportEmail } from "@/lib/site-config";
import { LIGHT_FIRST_PAINT_SCRIPT } from "@/lib/light-app-paths";
import { ANNOUNCEMENT_FIRST_PAINT_SCRIPT } from "@/lib/announcement";
import { A7S_STUB_SCRIPT } from "@/lib/analytics/a7s";

// The document shared by the root layouts. Each language has its own root layout (SEO_GEO_SPEC section 15):
// app/(zh-hans) for the Simplified site and the app, app/zh-tw for Traditional Chinese (Taiwan), so the
// document-level html lang is right while every page stays static.

export async function rootMetadata(): Promise<Metadata> {
  const { siteName } = await getPublicSiteSettings();

  return {
    title: siteName,
    description: `${siteName} - AI-powered chat application`,
    // Every page is noindex unless it builds its metadata with buildPageMetadata (public pages only).
    robots: NOINDEX_ROBOTS,
    icons: {
      icon: [
        { url: '/favicon.ico', sizes: 'any' },
        { url: '/favicon.svg', type: 'image/svg+xml' },
      ],
      apple: '/apple-touch-icon.png',
    },
  };
}

// Support inbox from the environment; the placeholder default is not a real inbox, so leave contactPoint out.
function publicSupportEmail() {
  const value = resolveSupportEmail();
  return value.endsWith('@example.com') ? null : value;
}

export function RootDocument({ locale, children }: { locale: SiteLocale; children: React.ReactNode }) {
  // Vercel Web Analytics and Speed Insights only report from Vercel production-mode deployments.
  const onVercel =
    process.env.NODE_ENV === 'production' &&
    (process.env.VERCEL === '1' || Boolean(process.env.VERCEL_URL));

  return (
    // suppressHydrationWarning: the scripts below set data-first-paint and data-announcement-closed on <html> before React hydrates it.
    <html lang={SITE_LOCALES[locale].htmlLang} suppressHydrationWarning>
      <head>
        {locale === "zh-Hans" && <script type="module" async dangerouslySetInnerHTML={{ __html: WORKSPACE_OPENING_SCRIPT }} />}
        {/* A light signed-in page paints light from its first frame (light-app-paths.ts): this runs before the first paint. */}
        <script dangerouslySetInnerHTML={{ __html: LIGHT_FIRST_PAINT_SCRIPT }} />
        {/* An announcement this browser closed stays out of the first frame too (announcement.ts): also before the first paint. */}
        <script dangerouslySetInnerHTML={{ __html: ANNOUNCEMENT_FIRST_PAINT_SCRIPT }} />
        {/* A7s queue stub (ANALYTICS-A7S): it only queues calls and sends nothing. The tracker tag itself joins <head> from
            SiteAnalytics once statistics consent allows it (lib/analytics/a7s.ts), so the consent rules still hold. */}
        <script dangerouslySetInnerHTML={{ __html: A7S_STUB_SCRIPT }} />
      </head>
      <body className="antialiased">
        <JsonLd data={[organizationJsonLd({ supportEmail: publicSupportEmail() }), websiteJsonLd()]} />
        <MiSansFont />
        <Provider>
          {children}
          {/* Statistics consent bar, GA4 and Vercel statistics (ANALYTICS plan §3, ANALYTICS-CONSENT). */}
          <SiteAnalytics onVercel={onVercel} locale={locale} />
          {/* CHAT-LANGUAGE: a sign-up from the Traditional Chinese pages starts its AI replies in Traditional Chinese. */}
          <EntryReplyLanguage />
        </Provider>
        <Toaster />
      </body>
    </html>
  );
}
