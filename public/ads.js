(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.GlossareelAds = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window, () => {
  'use strict';

  /**
   * Default AdMob banner configuration.
   *
   * Uses Google's official public TEST banner ad unit IDs by default so
   * development builds never risk invalid-traffic violations.
   *
   * Before publishing to Google Play or the App Store:
   * 1. Set `isTesting: false`.
   * 2. Replace `androidBannerId` and `iosBannerId` with your real AdMob
   *    banner ad unit IDs from https://apps.admob.com/.
   * 3. Add your AdMob App IDs to AndroidManifest.xml and Info.plist.
   */
  const ADMOB_CONFIG = {
    isTesting: true,
    androidBannerId: 'ca-app-pub-3940256099942544/6300978111',
    iosBannerId: 'ca-app-pub-3940256099942544/2934735716',
    bannerSize: 'BANNER',
    bannerPosition: 'BOTTOM_CENTER',
    margin: 0
  };

  function getCapacitor(win) {
    const target = win || (typeof window !== 'undefined' ? window : null);
    return target && target.Capacitor ? target.Capacitor : null;
  }

  function getAdMobPlugin(capacitor) {
    if (!capacitor || !capacitor.Plugins || !capacitor.Plugins.AdMob) {
      return null;
    }
    return capacitor.Plugins.AdMob;
  }

  function getPlatform(capacitor) {
    if (!capacitor || typeof capacitor.getPlatform !== 'function') {
      return 'web';
    }
    return capacitor.getPlatform();
  }

  function isNativeCapacitor(capacitor) {
    return Boolean(
      capacitor &&
      typeof capacitor.isNativePlatform === 'function' &&
      capacitor.isNativePlatform()
    );
  }

  function getBannerAdId(platform, config = ADMOB_CONFIG) {
    if (platform === 'ios') {
      return config.iosBannerId || '';
    }
    if (platform === 'android') {
      return config.androidBannerId || '';
    }
    return '';
  }

  function setBannerReservedHeight(doc, heightPx, active) {
    if (!doc || !doc.documentElement) return;
    const adSlot = typeof doc.getElementById === 'function' ? doc.getElementById('ad-slot') : null;
    if (active) {
      doc.documentElement.dataset.admob = 'active';
      const numeric = Number(heightPx);
      if (Number.isFinite(numeric) && numeric > 0) {
        doc.documentElement.style.setProperty('--admob-banner-height', `${Math.ceil(numeric)}px`);
      }
      if (adSlot) {
        adSlot.setAttribute('aria-hidden', 'false');
      }
    } else {
      delete doc.documentElement.dataset.admob;
      doc.documentElement.style.removeProperty('--admob-banner-height');
      if (adSlot) {
        adSlot.setAttribute('aria-hidden', 'true');
      }
    }
  }

  function waitForDocumentVisible(doc) {
    if (!doc || doc.visibilityState !== 'hidden' || typeof doc.addEventListener !== 'function') {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      function onVisChange() {
        if (doc.visibilityState === 'visible') {
          doc.removeEventListener('visibilitychange', onVisChange);
          resolve();
        }
      }
      doc.addEventListener('visibilitychange', onVisChange);
    });
  }

  async function requestIosTrackingIfNeeded(admob, platform, doc) {
    if (platform !== 'ios') return;
    if (typeof admob.trackingAuthorizationStatus !== 'function') return;
    if (typeof admob.requestTrackingAuthorization !== 'function') return;

    try {
      await waitForDocumentVisible(doc);
      const tracking = await admob.trackingAuthorizationStatus();
      if (tracking && tracking.status === 'notDetermined') {
        await admob.requestTrackingAuthorization();
      }
    } catch {
      // Ignore ATT errors so ads can still proceed in non-personalized mode.
    }
  }

  async function requestConsentIfAvailable(admob, isTesting) {
    if (typeof admob.requestConsentInfo !== 'function') {
      return { canRequestAds: true, privacyOptionsRequired: false };
    }

    try {
      const options = isTesting ? { debugGeography: 1 } : undefined;
      let consentInfo = await admob.requestConsentInfo(options);
      if (
        consentInfo &&
        consentInfo.isConsentFormAvailable &&
        consentInfo.status === 'REQUIRED' &&
        typeof admob.showConsentForm === 'function'
      ) {
        consentInfo = await admob.showConsentForm();
      }
      const canRequestAds =
        !consentInfo || typeof consentInfo.canRequestAds !== 'boolean'
          ? true
          : consentInfo.canRequestAds;
      const privacyOptionsRequired = Boolean(
        consentInfo && consentInfo.privacyOptionsRequirementStatus === 'REQUIRED'
      );
      return { canRequestAds, privacyOptionsRequired };
    } catch {
      // Fail closed when consent status cannot be verified (e.g. offline or UMP error)
      // to remain compliant with GDPR / Google EU User Consent Policy.
      return { canRequestAds: false, privacyOptionsRequired: false };
    }
  }

  function resolveConfig(win, overrideConfig) {
    const globalConfig =
      win && win.GLOSSAREEL_ADS_CONFIG && typeof win.GLOSSAREEL_ADS_CONFIG === 'object'
        ? win.GLOSSAREEL_ADS_CONFIG
        : null;
    return {
      ...ADMOB_CONFIG,
      ...(globalConfig || {}),
      ...(overrideConfig || {})
    };
  }

  let activeBannerShown = false;
  let listenersAttached = false;
  let measuredBannerHeight = 0;
  let privacyOptionsRequiredState = false;
  let activeAdMobPlugin = null;

  /**
   * Initializes Google AdMob and displays a bottom banner when running inside
   * a native Capacitor Android/iOS build with `@capacitor-community/admob`.
   * On regular web/PWA browsers it is a safe no-op.
   */
  async function initAdMob(options = {}) {
    const win = options.window || (typeof window !== 'undefined' ? window : null);
    const config = resolveConfig(win, options.config);
    const doc = options.document || (typeof document !== 'undefined' ? document : null);
    const capacitor = options.capacitor || getCapacitor(win);

    if (!isNativeCapacitor(capacitor)) {
      return { status: 'skipped', reason: 'not-native' };
    }

    const platform = getPlatform(capacitor);
    const adId = getBannerAdId(platform, config);
    if (!adId) {
      return { status: 'skipped', reason: 'unsupported-platform' };
    }

    const admob = options.admob || getAdMobPlugin(capacitor);
    if (!admob) {
      return { status: 'skipped', reason: 'plugin-missing' };
    }

    activeAdMobPlugin = admob;

    if (activeBannerShown) {
      return {
        status: 'active',
        platform,
        adId,
        privacyOptionsRequired: privacyOptionsRequiredState
      };
    }

    try {
      // 1. Run UMP consent first (required before ads/tracking in EEA/UK).
      const { canRequestAds, privacyOptionsRequired } = await requestConsentIfAvailable(
        admob,
        Boolean(config.isTesting)
      );
      privacyOptionsRequiredState = privacyOptionsRequired;

      if (!canRequestAds) {
        setBannerReservedHeight(doc, 0, false);
        return {
          status: 'skipped',
          reason: 'consent-denied',
          privacyOptionsRequired
        };
      }

      // 2. Request iOS App Tracking Transparency only while the app is active.
      await requestIosTrackingIfNeeded(admob, platform, doc);

      // 3. Initialize Mobile Ads SDK after consent & ATT.
      if (typeof admob.initialize === 'function') {
        await admob.initialize({
          initializeForTesting: Boolean(config.isTesting)
        });
      }

      if (!listenersAttached && typeof admob.addListener === 'function') {
        listenersAttached = true;
        admob.addListener('bannerAdSizeChanged', (size) => {
          const height = size && Number(size.height);
          if (Number.isFinite(height) && height > 0) {
            measuredBannerHeight = Math.ceil(height);
            setBannerReservedHeight(doc, measuredBannerHeight, true);
          }
        });
        admob.addListener('bannerAdLoaded', () => {
          setBannerReservedHeight(doc, measuredBannerHeight || 50, true);
        });
        admob.addListener('bannerAdFailedToLoad', () => {
          activeBannerShown = false;
          measuredBannerHeight = 0;
          setBannerReservedHeight(doc, 0, false);
        });
      }

      await admob.showBanner({
        adId,
        adSize: config.bannerSize,
        position: config.bannerPosition,
        margin: config.margin,
        isTesting: Boolean(config.isTesting)
      });

      activeBannerShown = true;
      setBannerReservedHeight(doc, measuredBannerHeight || 50, true);
      return {
        status: 'active',
        platform,
        adId,
        privacyOptionsRequired
      };
    } catch (err) {
      activeBannerShown = false;
      measuredBannerHeight = 0;
      setBannerReservedHeight(doc, 0, false);
      return { status: 'error', error: err };
    }
  }

  function isPrivacyOptionsRequired() {
    return privacyOptionsRequiredState;
  }

  async function showPrivacyOptions(options = {}) {
    const win = options.window || (typeof window !== 'undefined' ? window : null);
    const capacitor = options.capacitor || getCapacitor(win);
    const admob = options.admob || activeAdMobPlugin || getAdMobPlugin(capacitor);
    if (!admob || typeof admob.showPrivacyOptionsForm !== 'function') {
      return { status: 'unavailable' };
    }
    try {
      await admob.showPrivacyOptionsForm();
      return { status: 'shown' };
    } catch (err) {
      return { status: 'error', error: err };
    }
  }

  /**
   * Resets internal banner state (used by unit tests).
   */
  function resetStateForTest() {
    activeBannerShown = false;
    listenersAttached = false;
    measuredBannerHeight = 0;
    privacyOptionsRequiredState = false;
    activeAdMobPlugin = null;
  }

  return {
    ADMOB_CONFIG,
    getBannerAdId,
    isNativeCapacitor,
    isPrivacyOptionsRequired,
    showPrivacyOptions,
    initAdMob,
    resetStateForTest
  };
});
