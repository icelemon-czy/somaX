#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

#define SOMAX_AUDIO_MAGIC           0x5853u
#define SOMAX_AUDIO_VER             1
#define SOMAX_AUDIO_HEADER_BYTES    14
#define SOMAX_AUDIO_KIND_UPLINK     1
#define SOMAX_AUDIO_KIND_DOWNLINK   2
#define SOMAX_AUDIO_KIND_CUE        3
#define SOMAX_UPLINK_FRAME_BYTES    640
#define SOMAX_DOWNLINK_FRAME_BYTES  960
#define SOMAX_PROTOCOL_VERSION      1

typedef struct {
    uint8_t ver;
    uint8_t kind;
    uint32_t seq;
    uint32_t response_id_hash;
    uint16_t length;
    const uint8_t *payload; /* points into caller buffer after header */
} somax_audio_frame_t;

typedef enum {
    SOMAX_CALL_IDLE = 0,
    SOMAX_CALL_CONNECTING,
    SOMAX_CALL_LISTENING,
    SOMAX_CALL_USER_SPEAKING,
    SOMAX_CALL_RESPONDING,
    SOMAX_CALL_ENDED,
} somax_call_state_t;

typedef enum {
    SOMAX_TASK_QUEUED = 0,
    SOMAX_TASK_RUNNING,
    SOMAX_TASK_DONE,
    SOMAX_TASK_FAILED,
    SOMAX_TASK_CANCELLED,
    SOMAX_TASK_TIMEOUT,
    SOMAX_TASK_NEEDS_USER,
} somax_task_status_t;

typedef struct {
    somax_call_state_t call;
    char phase[32];
    bool reconnecting;
    bool muted;
    char reason[64];
} somax_ui_state_t;

typedef struct {
    char task_id[48];
    char text[160];
    somax_task_status_t status;
    char progress[96];
    int64_t started_at;
    int pending;
    int task_count;
} somax_ui_task_t;

typedef struct {
    char item_id[48];
    char text[256];
    bool ok;
} somax_ui_transcript_t;

typedef struct {
    char response_id[48];
    char delta[256];
    bool done;
    char kind[16];
} somax_ui_caption_t;

typedef struct {
    char code[48];
    char message[160];
    char task_id[48];
} somax_ui_notice_t;

typedef enum {
    SOMAX_MSG_UNKNOWN = 0,
    SOMAX_MSG_HELLO_ACK,
    SOMAX_MSG_PAIR_ACK,
    SOMAX_MSG_UI_STATE,
    SOMAX_MSG_UI_USER_TRANSCRIPT,
    SOMAX_MSG_UI_ASSISTANT_CAPTION,
    SOMAX_MSG_UI_TASK,
    SOMAX_MSG_UI_RESULT,
    SOMAX_MSG_UI_STATS,
    SOMAX_MSG_UI_ERROR,
    SOMAX_MSG_UI_NOTICE,
    SOMAX_MSG_UI_SESSION,
    SOMAX_MSG_AUDIO_FLUSH,
    SOMAX_MSG_CUE,
    SOMAX_MSG_PING,
    SOMAX_MSG_PONG,
} somax_msg_type_t;

typedef struct {
    somax_msg_type_t type;
    bool paired;
    bool pair_ok;
    char session_id[64];
    char token[96];
    char pair_reason[64];
    somax_ui_state_t state;
    somax_ui_task_t task;
    somax_ui_transcript_t transcript;
    somax_ui_caption_t caption;
    somax_ui_notice_t notice;
    char result_summary[200];
    char result_task_id[48];
    int heard_count;
    int task_count;
    int duration;
    char worker[48];
    char model[64];
    char voice[48];
    char flush_response_id[48];
    uint32_t flush_response_id_hash;
    char flush_reason[48];
    char cue_name[24];
    int64_t ping_ts;
} somax_msg_t;

uint32_t somax_fnv1a32(const char *s);
esp_err_t somax_audio_frame_encode(uint8_t *out, size_t out_cap, size_t *out_len,
                                   uint8_t kind, uint32_t seq, uint32_t response_id_hash,
                                   const uint8_t *pcm, uint16_t pcm_len);
esp_err_t somax_audio_frame_decode(const uint8_t *buf, size_t len, somax_audio_frame_t *out);

char *somax_json_hello(const char *fw_ver, const char *device_id, const char *token,
                       bool speaker, bool local_vad);
char *somax_json_pair_request(const char *code, const char *device_id);
char *somax_json_call_start(const char *source);
char *somax_json_call_hangup(const char *reason);
char *somax_json_barge_in(const char *response_id, const char *source);
char *somax_json_audio_mute(bool muted);
char *somax_json_volume(int level);
char *somax_json_ping(int64_t ts);
char *somax_json_pong(int64_t ts);

esp_err_t somax_json_parse(const char *json, somax_msg_t *out);
const char *somax_call_state_str(somax_call_state_t st);
const char *somax_task_status_str(somax_task_status_t st);

#ifdef __cplusplus
}
#endif
