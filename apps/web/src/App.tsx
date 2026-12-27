import { lazy, Suspense } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router";
import { Layout } from "@/components/Layout";
import { PageLoading } from "@/components/ui";
import { Toaster } from "@/components/ui/toast";
import { useAuthStatus } from "@/lib/auth";
import { DashboardPage } from "@/pages/Dashboard";
import { LoginPage } from "@/pages/Login";
import { SetupPage } from "@/pages/Setup";
import { ChangePasswordPage } from "@/pages/ChangePassword";
import { t } from "@/lib/i18n";
import { DemoBanner } from "@/demo/DemoBanner";

// Her sayfa ilk açıldığında iner; ilk yüklemede yalnız giriş ve genel bakış gelir.
const AnalyticsPage = lazy(() => import("@/pages/Analytics").then((m) => ({ default: m.AnalyticsPage })));
const AppDetailPage = lazy(() => import("@/pages/AppDetail").then((m) => ({ default: m.AppDetailPage })));
const DatabaseDetailPage = lazy(() => import("@/pages/DatabaseDetail").then((m) => ({ default: m.DatabaseDetailPage })));
const ProjectDetailPage = lazy(() => import("@/pages/ProjectDetail").then((m) => ({ default: m.ProjectDetailPage })));
const ProjectsPage = lazy(() => import("@/pages/Projects").then((m) => ({ default: m.ProjectsPage })));
const SecurityPage = lazy(() => import("@/pages/Security").then((m) => ({ default: m.SecurityPage })));
const ServerDetailPage = lazy(() => import("@/pages/ServerDetail").then((m) => ({ default: m.ServerDetailPage })));
const ServersPage = lazy(() => import("@/pages/Servers").then((m) => ({ default: m.ServersPage })));
const DeploymentsPage = lazy(() => import("@/pages/Deployments").then((m) => ({ default: m.DeploymentsPage })));
const DatabasesPage = lazy(() => import("@/pages/Databases").then((m) => ({ default: m.DatabasesPage })));
const TemplatesPage = lazy(() => import("@/pages/Templates").then((m) => ({ default: m.TemplatesPage })));
const MonitoringPage = lazy(() => import("@/pages/Monitoring").then((m) => ({ default: m.MonitoringPage })));
const BackupsPage = lazy(() => import("@/pages/Backups").then((m) => ({ default: m.BackupsPage })));
const SchedulesPage = lazy(() => import("@/pages/Schedules").then((m) => ({ default: m.SchedulesPage })));
const GitSourcesPage = lazy(() => import("@/pages/GitSources").then((m) => ({ default: m.GitSourcesPage })));
const SshKeysPage = lazy(() => import("@/pages/SshKeysPage").then((m) => ({ default: m.SshKeysPage })));
const SettingsPage = lazy(() => import("@/pages/Settings").then((m) => ({ default: m.SettingsPage })));

const DEMO = import.meta.env.VITE_DEMO === "1";
// Alt yolda yayınlanınca (ör. xudbin.com/demo/) yönlendirme o yolun altında çalışsın.
const BASENAME = import.meta.env.BASE_URL.replace(/\/+$/, "") || undefined;

export function App() {
  const { data, isLoading, error } = useAuthStatus();

  if (isLoading) return <div className="min-h-dvh" />;
  if (error || !data)
    return <div className="grid min-h-dvh place-items-center px-4 text-center text-[15px] text-muted">{t("Panel sunucusuna ulaşılamıyor. Sunucunun çalıştığından emin olup sayfayı yenile.")}</div>;

  return (
    <>
      {data.setupRequired ? (
        <SetupPage />
      ) : !data.user ? (
        <LoginPage />
      ) : data.user.mustChangePassword ? (
        <ChangePasswordPage />
      ) : (
        <BrowserRouter basename={BASENAME}>
          {DEMO && <DemoBanner />}
          <Layout>
            <Suspense fallback={<PageLoading />}>
              <Routes>
                <Route path="/" element={<DashboardPage />} />
                <Route path="/projects" element={<ProjectsPage />} />
                <Route path="/projects/:id" element={<ProjectDetailPage />} />
                <Route path="/apps/:id" element={<AppDetailPage />} />
                <Route path="/databases/:id" element={<DatabaseDetailPage />} />
                <Route path="/servers" element={<ServersPage />} />
                <Route path="/servers/:id" element={<ServerDetailPage />} />
                <Route path="/security" element={<SecurityPage />} />
                <Route path="/analytics" element={<AnalyticsPage />} />
                <Route path="/settings" element={<SettingsPage />} />
                <Route path="/deployments" element={<DeploymentsPage />} />
                <Route path="/databases" element={<DatabasesPage />} />
                <Route path="/templates" element={<TemplatesPage />} />
                <Route path="/monitoring" element={<MonitoringPage />} />
                <Route path="/backups" element={<BackupsPage />} />
                <Route path="/schedules" element={<SchedulesPage />} />
                <Route path="/git" element={<GitSourcesPage />} />
                <Route path="/ssh-keys" element={<SshKeysPage />} />
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
            </Suspense>
          </Layout>
        </BrowserRouter>
      )}
      <Toaster />
    </>
  );
}
