'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  ADMOB_CONFIG,
  getBannerAdId,
  isNativeCapacitor,
  initAdMob,
  resetStateForTest
} = require('../public/ads');

function createMockDocument() {
  const properties = new Map();
  const dataset = {};
  return {
    documentElement: {
      dataset,
      style: {
        setProperty(key, value) {
          properties.set(key, value);
        },
        removeProperty(key) {
          properties.delete(key);
        },
        getPropertyValue(key) {
          return properties.get(key) || '';
        }
      }
    }
  };
}

test('ADMOB_CONFIG defaults to Google official test banner IDs', () => {
  assert.equal(ADMOB_CONFIG.isTesting, true);
  assert.equal(ADMOB_CONFIG.androidBannerId, 'ca-app-pub-3940256099942544/6300978111');
  assert.equal(ADMOB_CONFIG.iosBannerId, 'ca-app-pub-3940256099942544/2934735716');
  assert.equal(getBannerAdId('android'), ADMOB_CONFIG.androidBannerId);
  assert.equal(getBannerAdId('ios'), ADMOB_CONFIG.iosBannerId);
  assert.equal(getBannerAdId('web'), '');
});

test('initAdMob skips cleanly outside native Capacitor', async () => {
  resetStateForTest();
  assert.equal(isNativeCapacitor(null), false);

  const webResult = await initAdMob({
    capacitor: {
      isNativePlatform: () => false,
      getPlatform: () => 'web'
    },
    document: createMockDocument()
  });

  assert.deepEqual(webResult, { status: 'skipped', reason: 'not-native' });
});

test('initAdMob skips cleanly when native plugin is missing', async () => {
  resetStateForTest();
  const result = await initAdMob({
    capacitor: {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      Plugins: {}
    },
    document: createMockDocument()
  });

  assert.deepEqual(result, { status: 'skipped', reason: 'plugin-missing' });
});

test('initAdMob initializes Android banner and reacts to size/failure events', async () => {
  resetStateForTest();
  const calls = [];
  const listeners = new Map();
  const doc = createMockDocument();

  const admob = {
    async initialize(opts) {
      calls.push(['initialize', opts]);
    },
    async requestConsentInfo(opts) {
      calls.push(['requestConsentInfo', opts]);
      return { status: 'NOT_REQUIRED', isConsentFormAvailable: false, canRequestAds: true };
    },
    addListener(event, cb) {
      listeners.set(event, cb);
      return { remove() {} };
    },
    async showBanner(opts) {
      calls.push(['showBanner', opts]);
    }
  };

  const result = await initAdMob({
    capacitor: {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      Plugins: { AdMob: admob }
    },
    document: doc
  });

  assert.equal(result.status, 'active');
  assert.equal(result.platform, 'android');
  assert.equal(result.adId, ADMOB_CONFIG.androidBannerId);
  assert.equal(doc.documentElement.dataset.admob, 'active');
  assert.equal(doc.documentElement.style.getPropertyValue('--admob-banner-height'), '50px');

  assert.deepEqual(calls.map((c) => c[0]), ['initialize', 'requestConsentInfo', 'showBanner']);

  listeners.get('bannerAdSizeChanged')({ width: 320, height: 60 });
  assert.equal(doc.documentElement.style.getPropertyValue('--admob-banner-height'), '60px');

  listeners.get('bannerAdFailedToLoad')({ code: 3 });
  assert.equal(doc.documentElement.dataset.admob, undefined);
  assert.equal(doc.documentElement.style.getPropertyValue('--admob-banner-height'), '');
});

test('initAdMob requests iOS ATT authorization when notDetermined', async () => {
  resetStateForTest();
  const calls = [];
  const doc = createMockDocument();

  const admob = {
    async trackingAuthorizationStatus() {
      calls.push('trackingAuthorizationStatus');
      return { status: 'notDetermined' };
    },
    async requestTrackingAuthorization() {
      calls.push('requestTrackingAuthorization');
      return { status: 'authorized' };
    },
    async initialize() {
      calls.push('initialize');
    },
    async requestConsentInfo() {
      calls.push('requestConsentInfo');
      return { canRequestAds: true };
    },
    async showBanner(opts) {
      calls.push(['showBanner', opts.adId]);
    }
  };

  const result = await initAdMob({
    capacitor: {
      isNativePlatform: () => true,
      getPlatform: () => 'ios',
      Plugins: { AdMob: admob }
    },
    document: doc
  });

  assert.equal(result.status, 'active');
  assert.deepEqual(calls, [
    'trackingAuthorizationStatus',
    'requestTrackingAuthorization',
    'initialize',
    'requestConsentInfo',
    ['showBanner', ADMOB_CONFIG.iosBannerId]
  ]);
});

test('initAdMob skips banner when consent denies ads', async () => {
  resetStateForTest();
  let bannerShown = false;
  const doc = createMockDocument();

  const admob = {
    async initialize() {},
    async requestConsentInfo() {
      return { status: 'REQUIRED', isConsentFormAvailable: true, canRequestAds: false };
    },
    async showConsentForm() {
      return { status: 'OBTAINED', canRequestAds: false };
    },
    async showBanner() {
      bannerShown = true;
    }
  };

  const result = await initAdMob({
    capacitor: {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      Plugins: { AdMob: admob }
    },
    document: doc
  });

  assert.deepEqual(result, { status: 'skipped', reason: 'consent-denied' });
  assert.equal(bannerShown, false);
  assert.equal(doc.documentElement.dataset.admob, undefined);
});

test('initAdMob applies window.GLOSSAREEL_ADS_CONFIG overrides over test defaults', async () => {
  resetStateForTest();
  let initOpts = null;
  let bannerOpts = null;
  const doc = createMockDocument();

  const admob = {
    async initialize(opts) {
      initOpts = opts;
    },
    async requestConsentInfo() {
      return { canRequestAds: true };
    },
    async showBanner(opts) {
      bannerOpts = opts;
    }
  };

  const result = await initAdMob({
    window: {
      GLOSSAREEL_ADS_CONFIG: {
        isTesting: false,
        androidBannerId: 'ca-app-pub-1234567890123456/1111111111'
      }
    },
    capacitor: {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      Plugins: { AdMob: admob }
    },
    document: doc
  });

  assert.equal(result.status, 'active');
  assert.equal(result.adId, 'ca-app-pub-1234567890123456/1111111111');
  assert.deepEqual(initOpts, { initializeForTesting: false });
  assert.equal(bannerOpts.adId, 'ca-app-pub-1234567890123456/1111111111');
  assert.equal(bannerOpts.isTesting, false);
});

