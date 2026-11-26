import { App, PlatformProvider } from "@swiftcue/app";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { desktopPlatform } from "./desktopPlatform";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <PlatformProvider platform={desktopPlatform()}>
      <App />
    </PlatformProvider>
  </StrictMode>,
);
