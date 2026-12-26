#!/usr/bin/env bash
# Build (and optionally flash) the Soma firmware with a chosen UI character.
#
#   ./build.sh [--ui classic|christmas|xiaoban|shiba] [--flash] [--port <dev>] [--monitor]
#   LULU_UI=classic ./build.sh
#
# UI characters:
#   christmas  圣诞 Soma (default)      aliases: xmas, lulu-christmas
#   classic    经典 Soma                aliases: lulu
#   xiaoban    最初的小伴 (lavender bear) aliases: original, legacy
#   shiba      桌面柴犬 (second UI character) aliases: shiba-inu, dog
#
# Only the CONFIG_LULU_UI_CHARACTER_* choice lines in sdkconfig are rewritten;
# every other sdkconfig setting is kept as is.
set -euo pipefail

FW_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SDKCONFIG="$FW_DIR/sdkconfig"
IDF_ACTIVATE="/Users/zhiyongchen/.espressif/tools/activate_idf_v6.1.1.sh"
PORT="/dev/cu.usbserial-10"
UI="${LULU_UI:-christmas}"
DO_FLASH=0
DO_MONITOR=0

usage() {
    sed -n '2,13p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

while [ $# -gt 0 ]; do
    case "$1" in
        --ui) [ $# -ge 2 ] || { echo "error: --ui needs a value" >&2; exit 2; }; UI="$2"; shift 2 ;;
        --ui=*) UI="${1#--ui=}"; shift ;;
        --flash) DO_FLASH=1; shift ;;
        --port) [ $# -ge 2 ] || { echo "error: --port needs a value" >&2; exit 2; }; PORT="$2"; shift 2 ;;
        --port=*) PORT="${1#--port=}"; shift ;;
        --monitor) DO_MONITOR=1; shift ;;
        -h|--help) usage; exit 0 ;;
        *) echo "error: unknown argument: $1" >&2; usage; exit 2 ;;
    esac
done

case "$(echo "$UI" | tr '[:upper:]' '[:lower:]')" in
    christmas|xmas|lulu-christmas|lulu_christmas) UI=christmas; SYM=CONFIG_LULU_UI_CHARACTER_LULU_CHRISTMAS; LABEL="圣诞 Soma (lulu_christmas)" ;;
    classic|lulu)                                UI=classic;   SYM=CONFIG_LULU_UI_CHARACTER_LULU;           LABEL="经典 Soma (lulu)" ;;
    xiaoban|original|legacy)                     UI=xiaoban;   SYM=CONFIG_LULU_UI_CHARACTER_XIAOBAN;        LABEL="最初的小伴 (xiaoban)" ;;
    shiba|shiba-inu|shiba_inu|dog)               UI=shiba;     SYM=CONFIG_LULU_UI_CHARACTER_SHIBA;          LABEL="桌面柴犬 (shiba)" ;;
    *) echo "error: unknown UI '$UI' (use classic | christmas | xiaoban | shiba)" >&2; exit 2 ;;
esac

if [ -z "${IDF_PATH:-}" ]; then
    # shellcheck disable=SC1090
    source "$IDF_ACTIVATE" >/dev/null
fi
unset IDF_COMPONENT_LOCAL_STORAGE_URL || true

[ -f "$SDKCONFIG" ] || cp "$FW_DIR/sdkconfig.defaults" "$SDKCONFIG" 2>/dev/null || touch "$SDKCONFIG"

# Rewrite only the character choice lines.
python3 - "$SDKCONFIG" "$SYM" <<'PY'
import re, sys
path, sym = sys.argv[1], sys.argv[2]
syms = ["CONFIG_LULU_UI_CHARACTER_LULU_CHRISTMAS", "CONFIG_LULU_UI_CHARACTER_LULU", "CONFIG_LULU_UI_CHARACTER_XIAOBAN", "CONFIG_LULU_UI_CHARACTER_SHIBA"]
lines = open(path, encoding="utf-8").read().splitlines()
pat = re.compile(r"^(?:# )?(CONFIG_LULU_UI_CHARACTER_(?:LULU_CHRISTMAS|LULU|XIAOBAN|SHIBA))(?:=y| is not set)$")
out, inserted = [], False
for ln in lines:
    m = pat.match(ln)
    if m:
        if not inserted:
            out.extend([f"{s}=y" if s == sym else f"# {s} is not set" for s in syms])
            inserted = True
        continue
    out.append(ln)
if not inserted:
    out.extend([f"{s}=y" if s == sym else f"# {s} is not set" for s in syms])
open(path, "w", encoding="utf-8").write("\n".join(out) + "\n")
PY

echo "==> UI character: $LABEL  [$SYM=y]"
cd "$FW_DIR"
idf.py reconfigure
idf.py build

# Sanity check: the generated config really has the requested character.
if ! grep -q "^#define $SYM 1" "$FW_DIR/build/config/sdkconfig.h"; then
    echo "error: $SYM is not enabled in build/config/sdkconfig.h" >&2
    exit 1
fi

BIN="$FW_DIR/build/lulu.bin"
SIZE=$(stat -f %z "$BIN")
python3 - "$SIZE" <<'PY'
import sys
size = int(sys.argv[1]); part = 0x800000
print(f"==> lulu.bin: {size} bytes (0x{size:x}), 8 MiB factory partition: {part - size} bytes free ({(part - size) * 100 / part:.0f}%)")
PY
echo "==> Built UI character: $LABEL"

if [ $DO_FLASH -eq 1 ] || [ $DO_MONITOR -eq 1 ]; then
    ARGS=(-p "$PORT")
    [ $DO_FLASH -eq 1 ] && ARGS+=(flash)
    [ $DO_MONITOR -eq 1 ] && ARGS+=(monitor)
    idf.py "${ARGS[@]}"
fi
