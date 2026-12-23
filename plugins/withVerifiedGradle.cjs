const fs = require('node:fs');
const path = require('node:path');
const { withDangerousMod, withGradleProperties, withProjectBuildGradle } = require('expo/config-plugins');

const DISTRIBUTION = 'gradle-9.4.1-bin.zip';
// Published at https://gradle.org/release-checksums/
const DISTRIBUTION_SHA256 = '2ab2958f2a1e51120c326cad6f385153bb11ee93b3c216c5fccebfdfbb7ec6cb';
const JITPACK_LINE = /^[ \t]*maven \{ url ['"]https:\/\/(?:www\.)?jitpack\.io['"] \}\r?\n/gm;
const JITPACK_PROPERTY = 'react.includeJitpackRepository';

/** Gradle refuses a downloaded distribution whose bytes do not match this checksum. */
function pinDistribution(source) {
  const url = source.match(/^distributionUrl=.*\/([^/\r\n]+)\r?$/m)?.[1];
  if (url !== DISTRIBUTION) {
    throw new Error(`Gradle distribution changed to ${url}; review and record its published checksum.`);
  }
  const line = `distributionSha256Sum=${DISTRIBUTION_SHA256}`;
  const current = source.match(/^distributionSha256Sum=.*$/gm) ?? [];
  if (current.length === 0) return source.replace(/^distributionUrl=.*$/m, match => `${match}\n${line}`);
  if (current.length !== 1 || current[0] !== line) throw new Error('Gradle distribution checksum changed; review before building.');
  return source;
}

/** JitPack builds packages on request and nothing here needs it. */
function removeJitPack(source) {
  const result = source.replace(JITPACK_LINE, '');
  if (/jitpack/i.test(result)) throw new Error('Android repository template changed; review the JitPack entry.');
  return result;
}

/** React Native's Gradle plugin adds JitPack separately unless this property is false. */
function disableJitPackProperty(properties) {
  return [
    ...properties.filter(entry => !(entry.type === 'property' && entry.key === JITPACK_PROPERTY)),
    { type: 'property', key: JITPACK_PROPERTY, value: 'false' },
  ];
}

function installChecksums(projectRoot, platformRoot) {
  const wrapper = path.join(platformRoot, 'gradle/wrapper/gradle-wrapper.properties');
  fs.writeFileSync(wrapper, pinDistribution(fs.readFileSync(wrapper, 'utf8')));
  fs.copyFileSync(path.join(projectRoot, 'native/gradle/verification-metadata.xml'),
    path.join(platformRoot, 'gradle/verification-metadata.xml'));
}

module.exports = function withVerifiedGradle(config) {
  config = withProjectBuildGradle(config, result => {
    result.modResults.contents = removeJitPack(result.modResults.contents);
    return result;
  });
  config = withGradleProperties(config, result => {
    result.modResults = disableJitPackProperty(result.modResults);
    return result;
  });
  return withDangerousMod(config, ['android', result => {
    installChecksums(result.modRequest.projectRoot, result.modRequest.platformProjectRoot);
    return result;
  }]);
};
Object.assign(module.exports, { pinDistribution, removeJitPack, disableJitPackProperty, installChecksums, DISTRIBUTION_SHA256 });
