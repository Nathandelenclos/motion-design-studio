import { DocsLayout } from "fumadocs-ui/layouts/docs";
import { RootProvider } from "fumadocs-ui/provider/next";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { source } from "../lib/source";
import "./styles.css";

export const metadata: Metadata = {
  title: { default: "motion-design-studio", template: "%s | motion-design-studio" },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className="flex min-h-screen flex-col">
        <a
          href="#nd-page"
          className="sr-only focus:not-sr-only focus:fixed focus:top-4 focus:left-4 focus:z-50 focus:rounded-md focus:bg-fd-background focus:p-3 focus:text-fd-foreground"
        >
          Skip to content
        </a>
        <RootProvider search={{ enabled: false }}>
          <DocsLayout
            nav={{ title: "motion-design-studio" }}
            searchToggle={{ enabled: false }}
            tree={source.getPageTree()}
          >
            {children}
          </DocsLayout>
        </RootProvider>
      </body>
    </html>
  );
}
