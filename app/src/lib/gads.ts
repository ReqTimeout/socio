// Google Ads conversion — socio.id registration (reseller).
//
// Kode ini ENV-GATED: tanpa PUBLIC_GADS_AW_ID + PUBLIC_GADS_CONVERSION_LABEL
// (runtime public env), semua fungsi no-op. Jangan hardcode ID akun .my.
//
// Consent: ikut pilihan `socio_consent` yang tersimpan (localStorage/cookie).
// Default tanpa pilihan = granted; 'essential' = denied.

import { env } from "$env/dynamic/public";

const AW_ID = env.PUBLIC_GADS_AW_ID ?? "";
const SEND_TO = env.PUBLIC_GADS_CONVERSION_LABEL ?? "";
const CONVERSION_VALUE_IDR = Number(env.PUBLIC_GADS_CONVERSION_VALUE ?? 0) || 0;

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
    __gadsLoaded?: boolean;
  }
}

let bootstrapped = false;

function adConsentGranted(): boolean {
  try {
    const stored = localStorage.getItem("socio_consent") ?? "";
    if (!stored) {
      const m = document.cookie.match(/(?:^|;\s*)socio_consent=([^;]+)/);
      return m ? decodeURIComponent(m[1]) !== "essential" : true;
    }
    return stored === "all";
  } catch {
    return true;
  }
}

/** Muat gtag.js + config AW sekali. No-op di SSR / tanpa env / bila sudah. */
export function gadsInit(): void {
  if (typeof window === "undefined" || bootstrapped || !AW_ID) return;
  bootstrapped = true;

  const layer = (window.dataLayer = window.dataLayer ?? []);
  if (typeof window.gtag !== "function") {
    window.gtag = (...args: unknown[]) => {
      layer.push(args);
    };
  }
  const granted = adConsentGranted();
  window.gtag("consent", "default", {
    ad_storage: granted ? "granted" : "denied",
    ad_user_data: granted ? "granted" : "denied",
    ad_personalization: granted ? "granted" : "denied",
    analytics_storage: granted ? "granted" : "denied",
    wait_for_update: 500,
  });
  window.gtag("js", new Date());
  window.gtag("config", AW_ID, {
    linker: { domains: ["socio.id", "app.socio.id"], accept_incoming: true },
  });

  if (!window.__gadsLoaded) {
    window.__gadsLoaded = true;
    const s = document.createElement("script");
    s.async = true;
    s.src = `https://www.googletagmanager.com/gtag/js?id=${AW_ID}`;
    document.head.appendChild(s);
  }

  // Simpan gclid (backstop offline/manual); conversion tetap memakai cookie
  // _gcl_aw yang ditulis gtag saat config melihat ?gclid=.
  try {
    const g = new URLSearchParams(location.search).get("gclid");
    if (g) sessionStorage.setItem("socio_gclid", g);
  } catch {
    /* storage diblokir */
  }
}

/** Fire konversi registrasi RESELLER (bukan member gratis). Guard double-fire. */
export function fireResellerSignupConversion(transactionId?: string): void {
  if (typeof window === "undefined" || !SEND_TO || typeof window.gtag !== "function") return;
  try {
    if (sessionStorage.getItem("socio_gads_reg")) return;
    sessionStorage.setItem("socio_gads_reg", "1");
  } catch {
    /* storage diblokir — biarkan ONE_PER_CLICK yang menahan duplikat */
  }
  window.gtag("event", "conversion", {
    send_to: SEND_TO,
    value: CONVERSION_VALUE_IDR,
    currency: "IDR",
    ...(transactionId ? { transaction_id: transactionId } : {}),
  });
}

/** gclid yang sempat ditangkap (dipakai QA/offline fallback). */
export function capturedGclid(): string {
  try {
    return sessionStorage.getItem("socio_gclid") ?? "";
  } catch {
    return "";
  }
}
