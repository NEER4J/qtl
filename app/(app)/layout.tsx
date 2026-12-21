import { ReactNode, Suspense } from "react";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";

import { AppSidebar } from "@/components/sidebar/app-sidebar";
import { TopProgressBar } from "@/components/top-progress-bar";
import { Separator } from "@/components/ui/separator";
import { SidebarInset, SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";
import { getAuthClaims, getCurrentProfile } from "@/lib/auth/get-profile";
import { SearchDialog } from "@/components/sidebar/search-dialog";
import { ViewOnlyBanner } from "@/components/view-only-banner";
import {
  canAddOnPage,
  effectiveAllowedPageKeys,
  isAdminProfile,
  isPageAllowed,
} from "@/lib/permissions/check";
import {
  PAGE_REGISTRY,
  pageKeyForRequestPath,
  roleCanUpdatePage,
} from "@/lib/permissions/registry";

export default async function Layout({ children }: Readonly<{ children: ReactNode }>) {
  const claims = await getAuthClaims();
  if (!claims) redirect("/auth/login");

  const profile = await getCurrentProfile();
  if (!profile) {
    // Auth user exists but no profile yet (race) — send to login to retry.
    redirect("/auth/login");
  }
  if (!profile.active) redirect("/auth/login?error=account_disabled");
  if (profile.role === "portal_customer") redirect("/portal/invoices");

  // Per-user `allowed_pages` enforcement. Only the Admin (co_owner) bypasses;
  // owner is subject to it now (so the Settings section is blocked for owner).
  // The `x-pathname` header is set by middleware (lib/supabase/proxy.ts) so we
  // can identify which registered page the current URL belongs to.
  const pathname = (await headers()).get("x-pathname") ?? "";
  const pageKey = pageKeyForRequestPath(pathname);
  if (!isAdminProfile(profile)) {
    if (pageKey && !isPageAllowed(profile, pageKey)) {
      // Send the user somewhere they ARE allowed. /dashboard is the usual
      // landing pad, but if it's been revoked we fall back to the first page
      // they still have. If nothing is allowed at all, sign them out — there
      // is nothing for them in the app.
      const allowed = effectiveAllowedPageKeys(profile);
      const fallback =
        (allowed.has("dashboard") ? "/dashboard" : null) ??
        PAGE_REGISTRY.find((p) => allowed.has(p.key))?.path ??
        null;
      redirect(fallback ?? "/auth/login?error=no_access");
    }
  }

  // Pages where the role could change things but an admin switched this
  // person's Update off — the banner picks the current one from the URL.
  const viewOnlyPages = PAGE_REGISTRY.filter(
    // A person who may add (Parts: view + add) isn't view only.
    (p) => roleCanUpdatePage(profile.role, p.key) && !canAddOnPage(profile, p.key),
  ).map((p) => p.key);

  const cookieStore = await cookies();
  const defaultOpen = cookieStore.get("sidebar_state")?.value === "true";

  const userData = {
    id: claims.sub,
    name: profile.full_name || claims.email?.split("@")[0] || "User",
    email: claims.email || "",
    avatar: (claims.user_metadata?.avatar_url as string | undefined) || "",
  };

  return (
    <SidebarProvider defaultOpen={defaultOpen}>
      <Suspense fallback={null}>
        <TopProgressBar />
      </Suspense>
      <AppSidebar
        variant="sidebar"
        collapsible="icon"
        role={profile.role}
        allowedPages={profile.allowed_pages}
        user={{
          name: userData.name,
          email: userData.email,
          avatar: userData.avatar,
        }}
      />
      <SidebarInset
        className={cn(
          // min-w-0 is essential: SidebarInset is a flex child, and without it
          // a wide child (e.g. the Users / Sales tables) forces the whole
          // content area past the viewport instead of scrolling inside its own
          // overflow-auto container — which clips the toolbar + row actions.
          "min-w-0 max-w-full",
        )}
      >
        <header
          className={cn(
            "flex h-12 shrink-0 items-center gap-2 border-b border-border transition-[width,height] ease-linear",
            "sticky top-0 z-50 bg-background/60 backdrop-blur-md",
          )}
        >
          <div className="flex w-full items-center justify-between px-4 lg:px-6">
            <div className="flex items-center gap-1 lg:gap-2">
              <SidebarTrigger className="-ml-1" />
              <Separator orientation="vertical" className="mx-2 data-[orientation=vertical]:h-4" />
              <SearchDialog />
            </div>
          </div>
        </header>
        <div className="h-full min-w-0 p-4 md:p-6">
          <ViewOnlyBanner viewOnlyPages={viewOnlyPages} />
          {children}
        </div>
      </SidebarInset>
    </SidebarProvider>
  );
}
