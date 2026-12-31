#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

#define LULU_AUDIO_MAGIC           0x5853u
#define LULU_AUDIO_VER             1
#define LULU_AUDIO_HEADER_BYTES    14
#define LULU_AUDIO_KIND_UPLINK     1
#define LULU_AUDIO_KIND_DOWNLINK   2
#define LULU_AUDIO_KIND_CUE        3
#define LULU_UPLINK_FRAME_BYTES    640
#define LULU_DOWNLINK_FRAME_BYTES  960
#define LULU_PROTOCOL_VERSION      1

typedef struct {
    uint8_t ver;
    uint8_t kind;
    uint32_t seq;
    uint32_t response_id_hash;
    uint16_t length;
    const uint8_t *payload; /* points into caller buffer after header */
} lulu_audio_frame_t;

typedef enum {
    LULU_CALL_IDLE = 0,
    LULU_CALL_CONNECTING,
    LULU_CALL_LISTENING,
    LULU_CALL_USER_SPEAKING,
    LULU_CALL_RESPONDING,
    LULU_CALL_ENDED,
} lulu_call_state_t;

typedef enum {
    LULU_TASK_QUEUED = 0,
    LULU_TASK_RUNNING,
    LULU_TASK_DONE,
    LULU_TASK_FAILED,
    LULU_TASK_CANCELLED,
    LULU_TASK_TIMEOUT,
    LULU_TASK_NEEDS_USER,
} lulu_task_status_t;

typedef struct {
    lulu_call_state_t call;
    char phase[32];
    bool reconnecting;
    bool muted;
    char reason[64];
} lulu_ui_state_t;

typedef struct {
    char task_id[48];
    char text[160];
    lulu_task_status_t status;
    char progress[96];
    int64_t started_at;
    int pending;
    int task_count;
} lulu_ui_task_t;

typedef struct {
    char item_id[48];
    char text[256];
    bool ok;
} lulu_ui_transcript_t;

typedef struct {
    char response_id[48];
    char delta[256];
    bool done;
    char kind[16];
} lulu_ui_caption_t;

typedef struct {
    char code[48];
    char message[160];
    char task_id[48];
} lulu_ui_notice_t;

typedef enum {
    LULU_MSG_UNKNOWN = 0,
    LULU_MSG_HELLO_ACK,
    LULU_MSG_PAIR_ACK,
    LULU_MSG_UI_STATE,
    LULU_MSG_UI_USER_TRANSCRIPT,
    LULU_MSG_UI_ASSISTANT_CAPTION,
    LULU_MSG_UI_TASK,
    LULU_MSG_UI_RESULT,
    LULU_MSG_UI_STATS,
    LULU_MSG_UI_ERROR,
    LULU_MSG_UI_NOTICE,
    LULU_MSG_UI_SESSION,
    LULU_MSG_AUDIO_FLUSH,
    LULU_MSG_CUE,
    LULU_MSG_DEVICE_CONTROL,
    LULU_MSG_PING,
    LULU_MSG_PONG,
    LULU_MSG_UI_MOOD,
} lulu_msg_type_t;

typedef struct {
    lulu_msg_type_t type;
    bool paired;
    bool pair_ok;
    char session_id[64];
    char token[96];
    char pair_reason[64];
    lulu_ui_state_t state;
    lulu_ui_task_t task;
    lulu_ui_transcript_t transcript;
    lulu_ui_caption_t caption;
    lulu_ui_notice_t notice;
    char result_summary[200];
    char result_detail[640];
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
    char ctrl_action[24];
    int ctrl_volume;
    char ctrl_page[24];
    char ctrl_request_id[48];
    bool ctrl_keep_camera_on;
    bool ctrl_enabled;
    bool ctrl_has_enabled;
    char ctrl_announce_mode[16];
    int64_t ping_ts;
    char mood[12];   /* ui.mood: happy | curious | sleepy, empty if absent */
    int mood_hour;   /* ui.mood: local hour 0-23, -1 if absent */
} lulu_msg_t;

uint32_t lulu_fnv1a32(const char *s);
esp_err_t lulu_audio_frame_encode(uint8_t *out, size_t out_cap, size_t *out_len,
                                   uint8_t kind, uint32_t seq, uint32_t response_id_hash,
                                   const uint8_t *pcm, uint16_t pcm_len);
esp_err_t lulu_audio_frame_decode(const uint8_t *buf, size_t len, lulu_audio_frame_t *out);

char *lulu_json_hello(const char *fw_ver, const char *device_id, const char *token,
                       bool speaker, bool local_vad);
char *lulu_json_pair_request(const char *code, const char *device_id);
char *lulu_json_call_start(const char *source);
char *lulu_json_call_hangup(const char *reason);
char *lulu_json_barge_in(const char *response_id, const char *source, uint32_t response_hash);
char *lulu_json_audio_mute(bool muted);
char *lulu_json_volume(int level);
char *lulu_json_ping(int64_t ts);
char *lulu_json_pong(int64_t ts);
char *lulu_json_camera_state(bool enabled);
char *lulu_json_ui_dnd(bool enabled);
char *lulu_json_ui_audio(const char *announce_mode, bool speaker_enabled, int volume, bool quiet_hours_enabled);
char *lulu_json_announce_stop(void);
char *lulu_json_csi_status(const char *room_id, bool active, int rssi, float pkt_rate,
                           int motion_score, const char *state);

esp_err_t lulu_json_parse(const char *json, lulu_msg_t *out);
const char *lulu_call_state_str(lulu_call_state_t st);
const char *lulu_task_status_str(lulu_task_status_t st);

#ifdef __cplusplus
}
#endif
