cmake_minimum_required(VERSION 3.16)
project(voice_ui_sim C CXX)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_C_STANDARD 99)

set(LVGL_DIR ${CMAKE_CURRENT_SOURCE_DIR}/../ui-refs/dl/lvgl95)
set(LV_BUILD_CONF_PATH ${CMAKE_CURRENT_SOURCE_DIR}/lv_conf.h CACHE STRING "" FORCE)
add_subdirectory(${LVGL_DIR} lvgl)

file(GLOB ASSET_SRCS
  ${CMAKE_CURRENT_SOURCE_DIR}/assets/*.c
  ${CMAKE_CURRENT_SOURCE_DIR}/char_assets/*.c
)

add_executable(voice_ui_sim
  main.cpp
  src/voice_ui.c
  src/char_live.c
  ${ASSET_SRCS}
)
target_include_directories(voice_ui_sim PRIVATE
  ${CMAKE_CURRENT_SOURCE_DIR}
  ${CMAKE_CURRENT_SOURCE_DIR}/src
  ${CMAKE_CURRENT_SOURCE_DIR}/assets
  ${CMAKE_CURRENT_SOURCE_DIR}/char_assets
)
target_compile_definitions(voice_ui_sim PRIVATE LV_CONF_INCLUDE_SIMPLE)
target_link_libraries(voice_ui_sim PRIVATE lvgl m)
find_package(Freetype REQUIRED)
target_include_directories(lvgl SYSTEM PUBLIC ${FREETYPE_INCLUDE_DIRS})
target_link_libraries(voice_ui_sim PRIVATE Freetype::Freetype)
