import { App, PlatformProvider } from "@swiftcue/app";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { webPlatform } from "./webPlatform";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <PlatformProvider platform={webPlatform()}>
      <App />
    </PlatformProvider>
  </StrictMode>,
);
