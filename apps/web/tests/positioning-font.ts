/* Copyright (c) 2026 Grayscale Luminary LLC. All rights reserved. */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";

// The standalone fixtures do not mount Next's font component. Serve the same local subsets without network access.
export async function positioningFont(page: Page) {
  const root = join(process.cwd(), "public/fonts/misans");
  const file = readdirSync(root).find(name => name.endsWith(".css"))!;
  await page.route(/\/[0-9a-f]{64}\.woff2$/, route =>
    route.fulfill({ path: join(root, new URL(route.request().url()).pathname.split("/").pop()!), contentType: "font/woff2" }));
  await page.addStyleTag({ content: readFileSync(join(root, file), "utf8") +
    ":root{--font-primary:MiSans,sans-serif}body,button,textarea,input{font-family:var(--font-primary)}" });
}
