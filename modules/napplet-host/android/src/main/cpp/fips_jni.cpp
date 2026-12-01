#include <jni.h>
#include <array>
#include <vector>
#include "hypergolic_fips.h"

#define HG_JNI(name) Java_org_nostrocket_hypergolic_host_FipsCore_##name
extern "C" {
JNIEXPORT jlong JNICALL HG_JNI(start)(JNIEnv*, jobject, jint psm) {
  if (psm <= 0 || psm > UINT16_MAX) return 0;
  return hg_fips_start(static_cast<uint16_t>(psm));
}
JNIEXPORT void JNICALL HG_JNI(stop)(JNIEnv*, jobject, jlong n) { hg_fips_stop(n); }
JNIEXPORT jint JNICALL HG_JNI(poll)(JNIEnv* env, jobject, jlong n, jlongArray out) {
  if (!out || env->GetArrayLength(out) < 4) return -1;
  HgFipsCommand command{};
  const auto status = hg_fips_poll(n, &command);
  if (status == 1) {
    jlong values[]{command.kind, command.psm, command.id, static_cast<jlong>(command.peer)};
    env->SetLongArrayRegion(out, 0, 4, values);
  }
  return status;
}
JNIEXPORT void JNICALL HG_JNI(seen)(JNIEnv*, jobject, jlong n, jlong peer, jint psm, jint rssi) {
  hg_fips_seen(n, peer, static_cast<uint16_t>(psm), static_cast<int16_t>(rssi));
}
JNIEXPORT jlong JNICALL HG_JNI(opened)(JNIEnv*, jobject, jlong n, jlong dial, jlong peer, jint tx, jint rx) {
  return hg_fips_opened(n, dial, peer, static_cast<uint16_t>(tx), static_cast<uint16_t>(rx));
}
JNIEXPORT void JNICALL HG_JNI(dialFailed)(JNIEnv*, jobject, jlong n, jlong dial, jlong peer) { hg_fips_dial_failed(n, dial, peer); }
JNIEXPORT void JNICALL HG_JNI(closed)(JNIEnv*, jobject, jlong n, jlong channel) { hg_fips_closed(n, channel); }

JNIEXPORT jboolean JNICALL HG_JNI(received)(JNIEnv* env, jobject, jlong n, jlong ch, jbyteArray data, jint count) {
  if (!data || count < 1 || count > env->GetArrayLength(data) || count > 65536) return JNI_FALSE;
  // A backpressured native call must never hold Android's GC critical section.
  thread_local std::vector<uint8_t> scratch;
  scratch.resize(count);
  env->GetByteArrayRegion(data, 0, count, reinterpret_cast<jbyte*>(scratch.data()));
  if (env->ExceptionCheck()) return JNI_FALSE;
  return hg_fips_received(n, ch, scratch.data(), count) > 0;
}
JNIEXPORT jint JNICALL HG_JNI(nextSend)(JNIEnv* env, jobject, jlong n, jlong ch, jbyteArray out) {
  if (!out || env->GetArrayLength(out) < 65536) return -1;
  thread_local std::array<uint8_t, 65536> buffer;
  auto count = hg_fips_next_send(n, ch, buffer.data(), buffer.size());
  if (count > static_cast<int32_t>(buffer.size())) return -1;
  if (count > 0) env->SetByteArrayRegion(out, 0, count, reinterpret_cast<jbyte*>(buffer.data()));
  return count;
}
JNIEXPORT jint JNICALL HG_JNI(takeStream)(JNIEnv* env, jobject, jlong n, jintArray role) {
  if (!role || env->GetArrayLength(role) < 1) return -1;
  int32_t server = 0;
  int32_t fd = hg_fips_take_stream(n, &server);
  if (fd >= 0) env->SetIntArrayRegion(role, 0, 1, &server);
  return fd;
}
}
