import manifestSource from "../public/brand/site.webmanifest?raw";
import { useSyncExternalStore } from "react";

// A rotated handset is wider than the portrait breakpoint. Require a short
// touch viewport for that case so a tablet keeps its regular layout.
const narrowViewport = "(max-width: 599px)";
const shortTouchViewport =
  "(orientation: landscape) and (pointer: coarse) and (max-height: 499px) and (max-width: 959px)";

function isPhoneLayout() {
  return (
    !window.hauntDesktop &&
    (matchMedia(narrowViewport).matches ||
      (Math.min(screen.width, screen.height) < 600 &&
        matchMedia(shortTouchViewport).matches))
  );
}
function subscribePhoneLayout(changed: () => void) {
  const queries = [matchMedia(narrowViewport), matchMedia(shortTouchViewport)];
  for (const query of queries) query.addEventListener("change", changed);
  return () => {
    for (const query of queries) query.removeEventListener("change", changed);
  };
}
export function usePhoneLayout() {
  return useSyncExternalStore(subscribePhoneLayout, isPhoneLayout);
}

export function installMobileWeb() {
  const root = document.documentElement;
  const theme = document.querySelector<HTMLMetaElement>(
    'meta[name="theme-color"]',
  );
  const link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
  const manifest = JSON.parse(manifestSource);
  const base = link?.href;
  if (base) {
    for (const key of ["id", "start_url", "scope"])
      manifest[key] = new URL(manifest[key], base).href;
    manifest.icons = manifest.icons.map((icon: { src: string }) => ({
      ...icon,
      src: new URL(icon.src, base).href,
    }));
  }
  let color = "";
  let manifestURL = "";
  const apply = () => {
    const next = root.style.getPropertyValue("--chrome-fill");
    if (!next || next === color) return;
    color = next;
    if (theme) theme.content = color;
    if (link && import.meta.env.MODE === "standalone") {
      const previous = manifestURL;
      manifestURL = URL.createObjectURL(
        new Blob(
          [
            JSON.stringify({
              ...manifest,
              theme_color: color,
              background_color: color,
            }),
          ],
          { type: "application/manifest+json" },
        ),
      );
      link.href = manifestURL;
      if (previous) URL.revokeObjectURL(previous);
    }
  };
  apply();
  window.addEventListener("haunt:palette", apply);
  if (!window.hauntDesktop) {
    const viewport = window.visualViewport;
    const resize = () => {
      const phone = isPhoneLayout();
      root.toggleAttribute("data-phone-layout", phone);
      // Safari's keyboard shrinks the visual viewport. Leave pinch zoom to the browser.
      if (phone && viewport?.scale === 1) {
        root.style.setProperty(
          "--phone-viewport-height",
          viewport.height + "px",
        );
        root.style.setProperty(
          "--phone-viewport-top",
          viewport.offsetTop + "px",
        );
      } else {
        root.style.removeProperty("--phone-viewport-height");
        root.style.removeProperty("--phone-viewport-top");
      }
    };
    resize();
    subscribePhoneLayout(resize);
    viewport?.addEventListener("resize", resize);
    viewport?.addEventListener("scroll", resize);
    return;
  }
  const preventGesture = (event: Event) => event.preventDefault();
  document.addEventListener("gesturestart", preventGesture, { passive: false });
  document.addEventListener("gesturechange", preventGesture, {
    passive: false,
  });
  document.addEventListener(
    "touchmove",
    (event) => {
      if (event.touches.length > 1) event.preventDefault();
    },
    { passive: false },
  );
  document.addEventListener(
    "wheel",
    (event) => {
      if (event.ctrlKey) event.preventDefault();
    },
    { passive: false },
  );
}
