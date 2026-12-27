import { FolderUp, GitBranch, Layers, Package } from "lucide-react";
import type { App } from "@/lib/api";
import { FrameworkLogo } from "./FrameworkLogo";

const SOURCE_ICON = { git: GitBranch, image: Package, compose: Layers, upload: FolderUp };

/** Uygulamanın simgesi: tanınan framework'ün logosu, yoksa kaynağının (git, imaj, Compose, yükleme) simgesi. */
export function AppIcon({ app, className = "size-4" }: { app: Pick<App, "framework" | "sourceType">; className?: string }) {
  const logo = app.framework && app.framework !== "auto" && (app.sourceType === "git" || app.sourceType === "upload");
  if (logo) return <FrameworkLogo id={app.framework} className={`${className} shrink-0`} />;
  const Icon = SOURCE_ICON[app.sourceType];
  return <Icon className={`${className} shrink-0 text-faint`} strokeWidth={1.8} />;
}
