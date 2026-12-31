#include "lulu_proto.h"
#include "lulu_audio.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "cJSON.h"
#include "esp_log.h"

static const char *TAG = "lulu_proto";

uint32_t lulu_fnv1a32(const char *s)
{
    uint32_t hash = 0x811c9dc5u;
    if (!s) return 0;
    for (const unsigned char *p = (const unsigned char *)s; *p; ++p) {
        hash ^= (uint32_t)(*p);
        hash *= 0x01000193u;
    }
    return hash;
}

esp_err_t lulu_audio_frame_encode(uint8_t *out, size_t out_cap, size_t *out_len,
                                   uint8_t kind, uint32_t seq, uint32_t response_id_hash,
                                   const uint8_t *pcm, uint16_t pcm_len)
{
    if (!out || !out_len) return ESP_ERR_INVALID_ARG;
    size_t need = LULU_AUDIO_HEADER_BYTES + (size_t)pcm_len;
    if (out_cap < need) return ESP_ERR_INVALID_SIZE;
    out[0] = (uint8_t)(LULU_AUDIO_MAGIC & 0xff);
    out[1] = (uint8_t)((LULU_AUDIO_MAGIC >> 8) & 0xff);
    out[2] = LULU_AUDIO_VER;
    out[3] = kind;
    out[4] = (uint8_t)(seq & 0xff);
    out[5] = (uint8_t)((seq >> 8) & 0xff);
    out[6] = (uint8_t)((seq >> 16) & 0xff);
    out[7] = (uint8_t)((seq >> 24) & 0xff);
    out[8] = (uint8_t)(response_id_hash & 0xff);
    out[9] = (uint8_t)((response_id_hash >> 8) & 0xff);
    out[10] = (uint8_t)((response_id_hash >> 16) & 0xff);
    out[11] = (uint8_t)((response_id_hash >> 24) & 0xff);
    out[12] = (uint8_t)(pcm_len & 0xff);
    out[13] = (uint8_t)((pcm_len >> 8) & 0xff);
    if (pcm_len && pcm) {
        memcpy(out + LULU_AUDIO_HEADER_BYTES, pcm, pcm_len);
    }
    *out_len = need;
    return ESP_OK;
}

esp_err_t lulu_audio_frame_decode(const uint8_t *buf, size_t len, lulu_audio_frame_t *out)
{
    if (!buf || !out || len < LULU_AUDIO_HEADER_BYTES) return ESP_ERR_INVALID_ARG;
    uint16_t magic = (uint16_t)buf[0] | ((uint16_t)buf[1] << 8);
    if (magic != LULU_AUDIO_MAGIC) return ESP_ERR_INVALID_RESPONSE;
    out->ver = buf[2];
    out->kind = buf[3];
    if (out->ver != LULU_AUDIO_VER) return ESP_ERR_NOT_SUPPORTED;
    if (out->kind != LULU_AUDIO_KIND_UPLINK &&
        out->kind != LULU_AUDIO_KIND_DOWNLINK &&
        out->kind != LULU_AUDIO_KIND_CUE) {
        return ESP_ERR_INVALID_ARG;
    }
    out->seq = (uint32_t)buf[4] | ((uint32_t)buf[5] << 8) |
               ((uint32_t)buf[6] << 16) | ((uint32_t)buf[7] << 24);
    out->response_id_hash = (uint32_t)buf[8] | ((uint32_t)buf[9] << 8) |
                            ((uint32_t)buf[10] << 16) | ((uint32_t)buf[11] << 24);
    out->length = (uint16_t)buf[12] | ((uint16_t)buf[13] << 8);
    if (len < LULU_AUDIO_HEADER_BYTES + out->length) return ESP_ERR_INVALID_SIZE;
    out->payload = buf + LULU_AUDIO_HEADER_BYTES;
    return ESP_OK;
}

static char *dup_json(cJSON *obj)
{
    if (!obj) return NULL;
    char *s = cJSON_PrintUnformatted(obj);
    cJSON_Delete(obj);
    return s;
}

char *lulu_json_hello(const char *fw_ver, const char *device_id, const char *token,
                       bool speaker, bool local_vad)
{
    cJSON *o = cJSON_CreateObject();
    cJSON_AddStringToObject(o, "type", "hello");
    cJSON_AddNumberToObject(o, "protocol_version", LULU_PROTOCOL_VERSION);
    cJSON_AddStringToObject(o, "firmware_version", fw_ver ? fw_ver : "0.3.0");
    cJSON_AddStringToObject(o, "device_id", device_id ? device_id : "korvo1");
    if (token && token[0]) cJSON_AddStringToObject(o, "token", token);
    cJSON *caps = cJSON_AddObjectToObject(o, "capabilities");
    cJSON_AddNumberToObject(caps, "screen_width", 800);
    cJSON_AddNumberToObject(caps, "screen_height", 480);
    cJSON_AddBoolToObject(caps, "aec", lulu_audio_aec_active());
    cJSON_AddBoolToObject(caps, "local_vad", local_vad);
    cJSON_AddBoolToObject(caps, "speaker", speaker);
    return dup_json(o);
}

char *lulu_json_pair_request(const char *code, const char *device_id)
{
    cJSON *o = cJSON_CreateObject();
    cJSON_AddStringToObject(o, "type", "pair.request");
    cJSON_AddStringToObject(o, "code", code ? code : "000000");
    cJSON_AddStringToObject(o, "device_id", device_id ? device_id : "korvo1");
    return dup_json(o);
}

char *lulu_json_call_start(const char *source)
{
    cJSON *o = cJSON_CreateObject();
    cJSON_AddStringToObject(o, "type", "call.start");
    cJSON_AddStringToObject(o, "source", source ? source : "button");
    return dup_json(o);
}

char *lulu_json_call_hangup(const char *reason)
{
    cJSON *o = cJSON_CreateObject();
    cJSON_AddStringToObject(o, "type", "call.hangup");
    if (reason) cJSON_AddStringToObject(o, "reason", reason);
    return dup_json(o);
}

char *lulu_json_barge_in(const char *response_id, const char *source, uint32_t response_hash)
{
    cJSON *o = cJSON_CreateObject();
    cJSON_AddStringToObject(o, "type", "barge_in");
    if (response_id) cJSON_AddStringToObject(o, "response_id", response_id);
    if (response_hash) cJSON_AddNumberToObject(o, "response_hash", (double)response_hash);
    cJSON_AddStringToObject(o, "source", source ? source : "local_vad");
    return dup_json(o);
}

char *lulu_json_audio_mute(bool muted)
{
    cJSON *o = cJSON_CreateObject();
    cJSON_AddStringToObject(o, "type", "audio.mute");
    cJSON_AddBoolToObject(o, "muted", muted);
    return dup_json(o);
}

char *lulu_json_volume(int level)
{
    if (level < 0) level = 0;
    if (level > 100) level = 100;
    cJSON *o = cJSON_CreateObject();
    cJSON_AddStringToObject(o, "type", "volume");
    cJSON_AddNumberToObject(o, "level", level);
    return dup_json(o);
}

char *lulu_json_ping(int64_t ts)
{
    cJSON *o = cJSON_CreateObject();
    cJSON_AddStringToObject(o, "type", "ping");
    cJSON_AddNumberToObject(o, "ts", (double)ts);
    return dup_json(o);
}

char *lulu_json_pong(int64_t ts)
{
    cJSON *o = cJSON_CreateObject();
    cJSON_AddStringToObject(o, "type", "pong");
    cJSON_AddNumberToObject(o, "ts", (double)ts);
    return dup_json(o);
}

char *lulu_json_csi_status(const char *room_id, bool active, int rssi, float pkt_rate,
                           int motion_score, const char *state)
{
    cJSON *o = cJSON_CreateObject();
    cJSON_AddStringToObject(o, "type", "csi.status");
    cJSON_AddStringToObject(o, "roomId", room_id ? room_id : "study");
    cJSON_AddBoolToObject(o, "active", active);
    cJSON_AddNumberToObject(o, "rssi", rssi);
    cJSON_AddNumberToObject(o, "pktRate", (double)((int)(pkt_rate * 10.0f + 0.5f)) / 10.0);
    cJSON_AddNumberToObject(o, "motionScore", motion_score);
    cJSON_AddStringToObject(o, "state", state ? state : "calibrating");
    return dup_json(o);
}

char *lulu_json_camera_state(bool enabled)
{
    cJSON *o = cJSON_CreateObject();
    cJSON_AddStringToObject(o, "type", "camera.state");
    cJSON_AddBoolToObject(o, "enabled", enabled);
    return dup_json(o);
}

char *lulu_json_ui_dnd(bool enabled)
{
    cJSON *o = cJSON_CreateObject();
    cJSON_AddStringToObject(o, "type", "ui.dnd");
    cJSON_AddBoolToObject(o, "enabled", enabled);
    return dup_json(o);
}

char *lulu_json_ui_audio(const char *announce_mode, bool speaker_enabled, int volume, bool quiet_hours_enabled)
{
    if (volume < 0) volume = 0;
    if (volume > 100) volume = 100;
    cJSON *o = cJSON_CreateObject();
    cJSON_AddStringToObject(o, "type", "ui.audio");
    cJSON_AddStringToObject(o, "announce_mode", announce_mode ? announce_mode : "auto");
    cJSON_AddBoolToObject(o, "speaker_enabled", speaker_enabled);
    cJSON_AddNumberToObject(o, "volume", volume);
    cJSON_AddBoolToObject(o, "quiet_hours_enabled", quiet_hours_enabled);
    return dup_json(o);
}

char *lulu_json_announce_stop(void)
{
    cJSON *o = cJSON_CreateObject();
    cJSON_AddStringToObject(o, "type", "announce.stop");
    cJSON_AddStringToObject(o, "reason", "tap");
    return dup_json(o);
}

static lulu_call_state_t parse_call(const char *s)
{
    if (!s) return LULU_CALL_IDLE;
    if (!strcmp(s, "connecting")) return LULU_CALL_CONNECTING;
    if (!strcmp(s, "listening")) return LULU_CALL_LISTENING;
    if (!strcmp(s, "user_speaking")) return LULU_CALL_USER_SPEAKING;
    if (!strcmp(s, "responding")) return LULU_CALL_RESPONDING;
    if (!strcmp(s, "ended")) return LULU_CALL_ENDED;
    return LULU_CALL_IDLE;
}

static lulu_task_status_t parse_task_status(const char *s)
{
    if (!s) return LULU_TASK_QUEUED;
    if (!strcmp(s, "running")) return LULU_TASK_RUNNING;
    if (!strcmp(s, "done")) return LULU_TASK_DONE;
    if (!strcmp(s, "failed")) return LULU_TASK_FAILED;
    if (!strcmp(s, "cancelled")) return LULU_TASK_CANCELLED;
    if (!strcmp(s, "timeout")) return LULU_TASK_TIMEOUT;
    if (!strcmp(s, "needs_user")) return LULU_TASK_NEEDS_USER;
    return LULU_TASK_QUEUED;
}

static void copy_str(char *dst, size_t n, const cJSON *obj, const char *key)
{
    const cJSON *v = cJSON_GetObjectItemCaseSensitive(obj, key);
    if (cJSON_IsString(v) && v->valuestring) {
        snprintf(dst, n, "%s", v->valuestring);
    } else {
        dst[0] = '\0';
    }
}

static void parse_ui_state(const cJSON *obj, lulu_ui_state_t *st)
{
    memset(st, 0, sizeof(*st));
    const cJSON *call = cJSON_GetObjectItemCaseSensitive(obj, "call");
    st->call = parse_call(cJSON_IsString(call) ? call->valuestring : NULL);
    copy_str(st->phase, sizeof(st->phase), obj, "phase");
    const cJSON *re = cJSON_GetObjectItemCaseSensitive(obj, "reconnecting");
    st->reconnecting = cJSON_IsTrue(re);
    const cJSON *mu = cJSON_GetObjectItemCaseSensitive(obj, "muted");
    st->muted = cJSON_IsTrue(mu);
    copy_str(st->reason, sizeof(st->reason), obj, "reason");
}

static void parse_ui_task(const cJSON *obj, lulu_ui_task_t *t)
{
    memset(t, 0, sizeof(*t));
    copy_str(t->task_id, sizeof(t->task_id), obj, "task_id");
    copy_str(t->text, sizeof(t->text), obj, "text");
    const cJSON *st = cJSON_GetObjectItemCaseSensitive(obj, "status");
    t->status = parse_task_status(cJSON_IsString(st) ? st->valuestring : NULL);
    copy_str(t->progress, sizeof(t->progress), obj, "progress");
    const cJSON *sa = cJSON_GetObjectItemCaseSensitive(obj, "started_at");
    if (cJSON_IsNumber(sa)) t->started_at = (int64_t)sa->valuedouble;
    const cJSON *pe = cJSON_GetObjectItemCaseSensitive(obj, "pending");
    if (cJSON_IsNumber(pe)) t->pending = pe->valueint;
    const cJSON *tc = cJSON_GetObjectItemCaseSensitive(obj, "task_count");
    if (cJSON_IsNumber(tc)) t->task_count = tc->valueint;
}

esp_err_t lulu_json_parse(const char *json, lulu_msg_t *out)
{
    if (!json || !out) return ESP_ERR_INVALID_ARG;
    memset(out, 0, sizeof(*out));
    out->mood_hour = -1;
    cJSON *root = cJSON_Parse(json);
    if (!root) {
        ESP_LOGW(TAG, "JSON parse failed");
        return ESP_ERR_INVALID_RESPONSE;
    }
    const cJSON *type = cJSON_GetObjectItemCaseSensitive(root, "type");
    if (!cJSON_IsString(type) || !type->valuestring) {
        cJSON_Delete(root);
        return ESP_ERR_INVALID_RESPONSE;
    }
    const char *t = type->valuestring;

    if (!strcmp(t, "hello_ack")) {
        out->type = LULU_MSG_HELLO_ACK;
        copy_str(out->session_id, sizeof(out->session_id), root, "session_id");
        out->paired = cJSON_IsTrue(cJSON_GetObjectItemCaseSensitive(root, "paired"));
        const cJSON *snap = cJSON_GetObjectItemCaseSensitive(root, "snapshot");
        if (cJSON_IsObject(snap)) {
            const cJSON *st = cJSON_GetObjectItemCaseSensitive(snap, "state");
            if (cJSON_IsObject(st)) parse_ui_state(st, &out->state);
            const cJSON *sess = cJSON_GetObjectItemCaseSensitive(snap, "session");
            if (cJSON_IsObject(sess)) {
                copy_str(out->worker, sizeof(out->worker), sess, "worker");
                copy_str(out->model, sizeof(out->model), sess, "model");
                copy_str(out->voice, sizeof(out->voice), sess, "voice");
            }
            const cJSON *tasks = cJSON_GetObjectItemCaseSensitive(snap, "tasks");
            if (cJSON_IsArray(tasks) && cJSON_GetArraySize(tasks) > 0) {
                parse_ui_task(cJSON_GetArrayItem(tasks, 0), &out->task);
            }
        }
    } else if (!strcmp(t, "pair.ack")) {
        out->type = LULU_MSG_PAIR_ACK;
        out->pair_ok = cJSON_IsTrue(cJSON_GetObjectItemCaseSensitive(root, "ok"));
        copy_str(out->token, sizeof(out->token), root, "token");
        copy_str(out->pair_reason, sizeof(out->pair_reason), root, "reason");
    } else if (!strcmp(t, "ui.state")) {
        out->type = LULU_MSG_UI_STATE;
        parse_ui_state(root, &out->state);
    } else if (!strcmp(t, "ui.user_transcript")) {
        out->type = LULU_MSG_UI_USER_TRANSCRIPT;
        copy_str(out->transcript.item_id, sizeof(out->transcript.item_id), root, "item_id");
        copy_str(out->transcript.text, sizeof(out->transcript.text), root, "text");
        out->transcript.ok = cJSON_IsTrue(cJSON_GetObjectItemCaseSensitive(root, "ok"));
    } else if (!strcmp(t, "ui.assistant_caption")) {
        out->type = LULU_MSG_UI_ASSISTANT_CAPTION;
        copy_str(out->caption.response_id, sizeof(out->caption.response_id), root, "response_id");
        copy_str(out->caption.delta, sizeof(out->caption.delta), root, "delta");
        out->caption.done = cJSON_IsTrue(cJSON_GetObjectItemCaseSensitive(root, "done"));
        copy_str(out->caption.kind, sizeof(out->caption.kind), root, "kind");
    } else if (!strcmp(t, "ui.task")) {
        out->type = LULU_MSG_UI_TASK;
        parse_ui_task(root, &out->task);
    } else if (!strcmp(t, "ui.result")) {
        out->type = LULU_MSG_UI_RESULT;
        copy_str(out->result_task_id, sizeof(out->result_task_id), root, "task_id");
        copy_str(out->result_summary, sizeof(out->result_summary), root, "summary");
        copy_str(out->result_detail, sizeof(out->result_detail), root, "detail");
    } else if (!strcmp(t, "ui.stats")) {
        out->type = LULU_MSG_UI_STATS;
        const cJSON *hc = cJSON_GetObjectItemCaseSensitive(root, "heard_count");
        const cJSON *tc = cJSON_GetObjectItemCaseSensitive(root, "task_count");
        const cJSON *du = cJSON_GetObjectItemCaseSensitive(root, "duration");
        if (cJSON_IsNumber(hc)) out->heard_count = hc->valueint;
        if (cJSON_IsNumber(tc)) out->task_count = tc->valueint;
        if (cJSON_IsNumber(du)) out->duration = du->valueint;
    } else if (!strcmp(t, "ui.error")) {
        out->type = LULU_MSG_UI_ERROR;
        copy_str(out->notice.code, sizeof(out->notice.code), root, "code");
        copy_str(out->notice.message, sizeof(out->notice.message), root, "message");
    } else if (!strcmp(t, "ui.notice")) {
        out->type = LULU_MSG_UI_NOTICE;
        copy_str(out->notice.code, sizeof(out->notice.code), root, "code");
        copy_str(out->notice.message, sizeof(out->notice.message), root, "message");
        copy_str(out->notice.task_id, sizeof(out->notice.task_id), root, "task_id");
    } else if (!strcmp(t, "ui.session")) {
        out->type = LULU_MSG_UI_SESSION;
        copy_str(out->worker, sizeof(out->worker), root, "worker");
        copy_str(out->model, sizeof(out->model), root, "model");
        copy_str(out->voice, sizeof(out->voice), root, "voice");
    } else if (!strcmp(t, "audio.flush")) {
        out->type = LULU_MSG_AUDIO_FLUSH;
        copy_str(out->flush_response_id, sizeof(out->flush_response_id), root, "response_id");
        const cJSON *h = cJSON_GetObjectItemCaseSensitive(root, "response_id_hash");
        if (cJSON_IsNumber(h)) out->flush_response_id_hash = (uint32_t)h->valuedouble;
        copy_str(out->flush_reason, sizeof(out->flush_reason), root, "reason");
    } else if (!strcmp(t, "cue")) {
        out->type = LULU_MSG_CUE;
        copy_str(out->cue_name, sizeof(out->cue_name), root, "name");
    } else if (!strcmp(t, "device.control")) {
        out->type = LULU_MSG_DEVICE_CONTROL;
        copy_str(out->ctrl_action, sizeof(out->ctrl_action), root, "action");
        out->ctrl_volume = -1;
        const cJSON *vol = cJSON_GetObjectItemCaseSensitive(root, "volume");
        if (cJSON_IsNumber(vol)) out->ctrl_volume = vol->valueint;
        copy_str(out->ctrl_page, sizeof(out->ctrl_page), root, "page");
        copy_str(out->ctrl_request_id, sizeof(out->ctrl_request_id), root, "request_id");
        const cJSON *keep = cJSON_GetObjectItemCaseSensitive(root, "keep_camera_on");
        out->ctrl_keep_camera_on = cJSON_IsTrue(keep);
        const cJSON *en = cJSON_GetObjectItemCaseSensitive(root, "enabled");
        if (cJSON_IsBool(en)) {
            out->ctrl_has_enabled = true;
            out->ctrl_enabled = cJSON_IsTrue(en);
        }
        copy_str(out->ctrl_announce_mode, sizeof(out->ctrl_announce_mode), root, "announce_mode");
    } else if (!strcmp(t, "ui.mood")) {
        out->type = LULU_MSG_UI_MOOD;
        copy_str(out->mood, sizeof(out->mood), root, "mood");
        const cJSON *hr = cJSON_GetObjectItemCaseSensitive(root, "hour");
        if (cJSON_IsNumber(hr) && hr->valueint >= 0 && hr->valueint <= 23) out->mood_hour = hr->valueint;
    } else if (!strcmp(t, "ping")) {
        out->type = LULU_MSG_PING;
        const cJSON *ts = cJSON_GetObjectItemCaseSensitive(root, "ts");
        if (cJSON_IsNumber(ts)) out->ping_ts = (int64_t)ts->valuedouble;
    } else if (!strcmp(t, "pong")) {
        out->type = LULU_MSG_PONG;
        const cJSON *ts = cJSON_GetObjectItemCaseSensitive(root, "ts");
        if (cJSON_IsNumber(ts)) out->ping_ts = (int64_t)ts->valuedouble;
    } else {
        out->type = LULU_MSG_UNKNOWN;
    }

    cJSON_Delete(root);
    return ESP_OK;
}

const char *lulu_call_state_str(lulu_call_state_t st)
{
    switch (st) {
    case LULU_CALL_CONNECTING: return "connecting";
    case LULU_CALL_LISTENING: return "listening";
    case LULU_CALL_USER_SPEAKING: return "user_speaking";
    case LULU_CALL_RESPONDING: return "responding";
    case LULU_CALL_ENDED: return "ended";
    default: return "idle";
    }
}

const char *lulu_task_status_str(lulu_task_status_t st)
{
    switch (st) {
    case LULU_TASK_RUNNING: return "running";
    case LULU_TASK_DONE: return "done";
    case LULU_TASK_FAILED: return "failed";
    case LULU_TASK_CANCELLED: return "cancelled";
    case LULU_TASK_TIMEOUT: return "timeout";
    case LULU_TASK_NEEDS_USER: return "needs_user";
    default: return "queued";
    }
}
