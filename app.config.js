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
      ...(development ? { permissions: [
        ...(config.android.permissions ?? []),
        'android.permission.BLUETOOTH_ADVERTISE',
        'android.permission.BLUETOOTH_CONNECT',
      ] } : {}),
      package: development ? config.android.package : release.applicationId,
    },
    ios: {
      ...config.ios,
      ...(development ? { infoPlist: {
        ...config.ios.infoPlist,
        NSLocalNetworkUsageDescription: 'Connect directly to the nearby phone you pair with Hypergolic.',
        NSBluetoothAlwaysUsageDescription: 'Find and connect to the nearby phone you choose in Hypergolic.',
      } } : {}),
      bundleIdentifier: variant === 'production' ? release.applicationId : config.ios.bundleIdentifier,
      buildNumber: String(config.android.versionCode),
    },
    extra: { ...config.extra, hypergolic: { variant } },
  };
};
