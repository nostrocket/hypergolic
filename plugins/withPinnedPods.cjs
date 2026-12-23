const fs = require('node:fs');
const path = require('node:path');
const { withDangerousMod } = require('expo/config-plugins');

/** CocoaPods keeps the reviewed versions and podspec checksums when this lockfile is present. */
function installLockfile(projectRoot, platformRoot) {
  fs.copyFileSync(path.join(projectRoot, 'native/ios/Podfile.lock'), path.join(platformRoot, 'Podfile.lock'));
}

module.exports = function withPinnedPods(config) {
  return withDangerousMod(config, ['ios', result => {
    installLockfile(result.modRequest.projectRoot, result.modRequest.platformProjectRoot);
    return result;
  }]);
};
module.exports.installLockfile = installLockfile;
