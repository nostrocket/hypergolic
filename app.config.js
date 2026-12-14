const release = require('./config/android-release.json');

module.exports = ({ config }) => {
  const variant = process.env.HYPERGOLIC_VARIANT ?? 'production';
  if (!['development', 'production'].includes(variant)) {
    throw new Error('HYPERGOLIC_VARIANT must be development or production.');
  }
  const development = variant === 'development';
  return {
    ...config,
    android: {
      ...config.android,
      permissions: [
        ...(config.android.permissions ?? []),
        'android.permission.BLUETOOTH_ADVERTISE',
        'android.permission.BLUETOOTH_CONNECT',
        ...(development ? ['android.permission.FOREGROUND_SERVICE_DATA_SYNC'] : []),
      ],
      package: development ? config.android.package : release.applicationId,
    },
    ios: {
      ...config.ios,
      entitlements: {
        ...config.ios.entitlements,
        'com.apple.developer.nfc.readersession.formats': ['TAG'],
      },
      infoPlist: {
        ...config.ios.infoPlist,
        UIBackgroundModes: [...new Set([...(config.ios.infoPlist?.UIBackgroundModes ?? []), 'audio'])],
        ...(development ? { NSLocalNetworkUsageDescription: 'Connect directly to the nearby phone you pair with Hypergolic.' } : {}),
        NSCameraUsageDescription: 'Scan a nearby phone’s neighborhood invitation.',
        NFCReaderUsageDescription: 'Read a neighborhood invitation from the phone you tap.',
        NSBluetoothAlwaysUsageDescription: 'Find and connect to the nearby phone you choose in Hypergolic.',
      },
      bundleIdentifier: variant === 'production' ? release.applicationId : config.ios.bundleIdentifier,
      buildNumber: String(config.android.versionCode),
    },
    extra: { ...config.extra, hypergolic: { variant } },
  };
};
