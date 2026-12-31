import { createRoot } from "react-dom/client";
import { HashRouter } from "react-router";
import { AuthProvider } from "@/app/auth/auth-provider";
import { LicenseProvider } from "@/app/license/license-provider";
import { DisplayLengthUnitProvider } from "@/app/project/display-length-unit-provider";
import { ProjectProvider } from "@/app/project/project-provider";
import App from "./app/App";
import { ConsoleDisplaysProvider } from "@/app/display/console-displays";
import { isolateSelectPicker } from "@/app/display/select-picker";
import { enableTwoFingerScroll } from "@/app/display/two-finger-scroll";
import "./styles/index.css";

// 先于界面注册，才能拦在各处快捷键前面
isolateSelectPicker(window);
enableTwoFingerScroll(window);

// 路由用 hash，开发态与打包后的本地页面服务按同一套路径匹配
createRoot(document.getElementById("root")!).render(
  <HashRouter>
    <LicenseProvider>
      <AuthProvider>
        <DisplayLengthUnitProvider>
          <ProjectProvider>
            <ConsoleDisplaysProvider>
              <App />
            </ConsoleDisplaysProvider>
          </ProjectProvider>
        </DisplayLengthUnitProvider>
      </AuthProvider>
    </LicenseProvider>
  </HashRouter>
);
