import { App, OverlayApp, PlatformProvider } from "@swiftcue/app";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { desktopPlatform, overlayBridge } from "./desktopPlatform";

// One renderer bundle, two windows: the dashboard, and the overlay (loaded with #overlay).
const root = createRoot(document.getElementById("root")!);

if (location.hash === "#overlay") {
  root.render(
    <StrictMode>
      <OverlayApp bridge={overlayBridge()} />
    </StrictMode>,
  );
} else {
  root.render(
    <StrictMode>
      <PlatformProvider platform={desktopPlatform()}>
        <App />
      </PlatformProvider>
    </StrictMode>,
  );
}
