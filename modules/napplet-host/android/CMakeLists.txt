cmake_minimum_required(VERSION 3.18)
project(hypergolic_body LANGUAGES CXX)
add_library(hypergolic_body SHARED src/main/cpp/body_jni.cpp ../ios/BodyVerifier/PublishedBodyEnvelope.cpp)
target_compile_features(hypergolic_body PRIVATE cxx_std_17)
target_include_directories(hypergolic_body PRIVATE ../ios/BodyVerifier)
target_link_options(hypergolic_body PRIVATE "-Wl,-z,max-page-size=16384")

if(HYPERGOLIC_FIPS)
  find_package(Python3 REQUIRED COMPONENTS Interpreter)
  set(fips_root "${CMAKE_CURRENT_SOURCE_DIR}/../../../native/fips")
  set(fips_archive "${CMAKE_CURRENT_BINARY_DIR}/libhypergolic_fips.a")
  get_filename_component(ndk_tools "${CMAKE_CXX_COMPILER}" DIRECTORY)
  file(GLOB_RECURSE fips_sources CONFIGURE_DEPENDS "${fips_root}/src/*.rs" "${fips_root}/fips-host/src/*.rs")
  add_custom_command(OUTPUT "${fips_archive}"
    COMMAND "${Python3_EXECUTABLE}" "${fips_root}/build-android.py"
            --abi "${ANDROID_ABI}" --api "${ANDROID_PLATFORM_LEVEL}" --tool-bin "${ndk_tools}" --out "${fips_archive}"
    DEPENDS ${fips_sources} "${fips_root}/Cargo.lock" "${fips_root}/Cargo.toml" "${fips_root}/fips-host/Cargo.toml" "${fips_root}/mobile.patch"
            "${fips_root}/build-android.py" "${fips_root}/prepare.py"
            "${fips_root}/toolchain.py" "${fips_root}/rust-version" VERBATIM)
  add_custom_target(hypergolic_fips_archive DEPENDS "${fips_archive}")
  add_library(hypergolic_fips_jni SHARED src/main/cpp/fips_jni.cpp)
  add_dependencies(hypergolic_fips_jni hypergolic_fips_archive)
  target_compile_features(hypergolic_fips_jni PRIVATE cxx_std_17)
  target_include_directories(hypergolic_fips_jni PRIVATE "${fips_root}/include")
  target_link_options(hypergolic_fips_jni PRIVATE "-Wl,-z,max-page-size=16384" "-Wl,--exclude-libs,ALL")
  target_link_libraries(hypergolic_fips_jni PRIVATE "${fips_archive}" android log dl m)
endif()
