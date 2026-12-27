set(TARGET_LIB_PATH "esp32s31")

# Lean esp-sr 3.0.0 component: only the linear/algorithmic AEC (esp_aec.h,
# AEC_MODE_FD_LOW_COST / SR_AEC engine). No wake word, multinet, neural AEC,
# TTS or model partition support.
idf_component_register(SRCS "src/esp_aec_models.c"
                       INCLUDE_DIRS "include/${TARGET_LIB_PATH}"
                       REQUIRES espressif__dl_fft
                       PRIV_REQUIRES espressif__esp-dl)

target_compile_definitions(${COMPONENT_LIB} PRIVATE ESP_SR_AEC_LINK_SR_AEC=1)

set(SR_LIB_DIR "${CMAKE_CURRENT_SOURCE_DIR}/lib/${TARGET_LIB_PATH}")
add_prebuilt_library(aecnet "${SR_LIB_DIR}/libaecnet.a" PRIV_REQUIRES ${COMPONENT_NAME})
add_prebuilt_library(esp_audio_processor "${SR_LIB_DIR}/libesp_audio_processor.a" PRIV_REQUIRES ${COMPONENT_NAME})
add_prebuilt_library(dl_lib "${SR_LIB_DIR}/libdl_lib.a" PRIV_REQUIRES ${COMPONENT_NAME})
idf_component_get_property(dl_fft_lib espressif__dl_fft COMPONENT_LIB)

set_target_properties(${COMPONENT_TARGET} PROPERTIES LINK_INTERFACE_MULTIPLICITY 4)
target_link_libraries(${COMPONENT_TARGET} aecnet esp_audio_processor dl_lib $<TARGET_FILE:${dl_fft_lib}>)
