#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Board-side linear echo cancellation (esp-sr AEC, full-duplex low-cost mode).
 * The reference is a software copy of the 16 kHz samples written to the speaker,
 * delay-aligned to the microphone by normalized cross-correlation. */

/* Creates the AEC instance and its PSRAM buffers. Returns true when AEC is active. */
bool lulu_aec_init(void);
bool lulu_aec_is_active(void);

/* Called from the playback task with the 16 kHz stereo frames written to the codec. */
void lulu_aec_push_reference(const int16_t *stereo, size_t frames);

/* Called from the capture task once per 20 ms mic frame (320 samples, 16 kHz mono).
 * Writes 320 cleaned samples to out. Adds a small fixed latency (about 60-80 ms)
 * while AEC is active. When AEC is inactive, copies mic to out unchanged. */
void lulu_aec_process_mic(const int16_t *mic, int16_t *out);

/* RMS of the delay-aligned reference for the most recent mic frame (0 when idle). */
float lulu_aec_reference_rms(void);

#ifdef __cplusplus
}
#endif
