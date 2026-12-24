#!/bin/bash
# Installs JobSearch Studio on a Mac, for people who don't code. The same line updates it:
#
#   curl -fsSL https://raw.githubusercontent.com/Susilkessav/jobsearch-studio/main/install.sh | bash
#
# No password, Homebrew or Apple developer tools. Everything goes in ~/JobSearchStudio, except one file that starts
# Studio when you log in (~/Library/LaunchAgents/com.jobsearch-studio-app.plist):
#   app/        the program, with your own data in app/data
#   tools/      Node, the PDF tools and a browser, used by Studio only
#   previous/   the version before the last update, until the next one
#   *.command   double-click to open, update or uninstall
#
# Everything is in functions and the last line starts it, so a download cut off half way does nothing.
set -euo pipefail

ROOT="${HOME:?}/JobSearchStudio"; APP="$ROOT/app"; TOOLS="$ROOT/tools"; LOG="$ROOT/install.log"
SOURCE="${STUDIO_SOURCE:-https://codeload.github.com/Susilkessav/jobsearch-studio/tar.gz/refs/heads/main}"
LINE='curl -fsSL https://raw.githubusercontent.com/Susilkessav/jobsearch-studio/main/install.sh | bash'
PAGE='http://127.0.0.1:4328'
MAMBA='https://github.com/mamba-org/micromamba-releases/releases/download/2.10.0-1/micromamba-osx'
MAMBA_ARM=488515013ecdeb3756bb81439a58d612866abecd0b3f3bbbc69de5e31a04efff
MAMBA_INTEL=0d6a447ffb45a422089b10da0ee284a975e3c511e8445d561ce527626c542324
PACKAGES='nodejs=24.22.3 tectonic=0.16.9 poppler=26.11.0' # these fit together; check both kinds of Mac before changing one
KEYS='apify ats gmail gmail-send hunter pollinations tsenta' # what Studio may have saved in Keychain
export PATH="$TOOLS/env/bin:/usr/bin:/bin:/usr/sbin:/sbin" TECTONIC_CACHE_DIR="$TOOLS/tex" PLAYWRIGHT_BROWSERS_PATH="$TOOLS/browsers"
export npm_config_cache="$ROOT/next/.npm" # nothing is left elsewhere in your home folder

DOING='' STOPPED='' SWAPPED='' LOCK=''
say() { printf '%s\n' "$@"; }
step() { DOING="$1"; say "$1"; printf '\n== %s\n' "$1" >> "$LOG"; }
stop() { DOING=''; say '' "$@"; exit 1; }
quiet() { "$@" >> "$LOG" 2>&1 < /dev/null; }
answers() { curl -fs -m 2 "$PAGE/health" > /dev/null 2>&1; }
service() { (cd "$APP" && node_modules/node/bin/node --import tsx ops/service.ts "$@"); }
wait_up() { local i; for i in $(seq 1 60); do if answers; then return 0; fi; sleep 1; done; echo "No answer after $i seconds" >> "$LOG"; return 1; }

# Whatever went wrong after the switch: the version that worked, and its data, are still in previous/.
put_back() {
  SWAPPED=''; quiet service uninstall || true
  rm -rf "${ROOT:?}/next"; mv "$APP" "$ROOT/next"; mv "$ROOT/previous" "$APP"; rm -rf "${ROOT:?}/next"
}
finish() {
  local code=$?
  if [ -n "$SWAPPED" ]; then put_back; say 'The version you had is back, with your data.'; fi
  if [ -n "$STOPPED" ]; then quiet service install || true; fi
  if [ -n "$LOCK" ]; then rm -rf "${ROOT:?}/next" "${ROOT:?}/next.tgz"; rmdir "$LOCK" || true; fi
  if [ "$code" = 0 ] || [ -z "$DOING" ]; then return 0; fi
  say '' "That didn't work, at: $DOING" 'Nothing of yours was changed. Check the internet connection, then paste the same line again.'
  say "If it stops there again, tell us at https://github.com/Susilkessav/jobsearch-studio/issues and add the last lines of $LOG (they may show your Mac's user name)."
}

check_mac() {
  local v free
  [ "$(uname -s)" = Darwin ] || stop 'Studio works only on a Mac.'
  [ "$(id -u)" != 0 ] || stop "Don't use sudo: paste the line as it is, in your own account."
  v=$(sw_vers -productVersion)
  awk -v v="$v" 'BEGIN{split(v,a,"."); exit !(a[1]>13 || a[1]==13 && a[2]>=5)}' || stop "This Mac has macOS $v. Studio needs 13.5 or newer: System Settings → General → Software Update."
  free=$(df -Pk "$HOME" | awk 'NR==2{print int($4/1048576)}')
  [ "$free" -ge 5 ] || stop "Studio needs 5 GB of free space and this Mac has $free GB."
  [ ! -e "$ROOT" ] || [ -e "$ROOT/.studio" ] || stop "There is already a folder called JobSearchStudio in your home folder that this installer didn't make. Rename it, then paste the line again."
}

get_tools() {
  [ "$(cat "$TOOLS/versions" 2> /dev/null)" != "$PACKAGES" ] || return 0
  local arch=64 sum=$MAMBA_INTEL how=create
  if [ "$(sysctl -n hw.optional.arm64 2> /dev/null)" = 1 ]; then arch=arm64 sum=$MAMBA_ARM; fi
  mkdir -p "$TOOLS/mamba"
  quiet curl -fL --retry 3 -o "$TOOLS/micromamba" "$MAMBA-$arch"
  echo "$sum  $TOOLS/micromamba" > "$TOOLS/sum"; quiet shasum -a 256 -c "$TOOLS/sum"
  chmod +x "$TOOLS/micromamba"
  if [ -d "$TOOLS/env/conda-meta" ]; then how=install; fi
  # shellcheck disable=SC2086
  quiet env HOME="$TOOLS/mamba" "$TOOLS/micromamba" $how -y --no-rc --override-channels -c conda-forge -r "$TOOLS/mamba" -p "$TOOLS/env" $PACKAGES
  rm -rf "${TOOLS:?}/mamba" "${TOOLS:?}/micromamba" "${TOOLS:?}/sum"
  echo "$PACKAGES" > "$TOOLS/versions"
}

get_studio() { # builds the new version beside the one you have
  rm -rf "${ROOT:?}/next"; mkdir "$ROOT/next"
  quiet curl -fL --retry 3 -o "$ROOT/next.tgz" "$SOURCE"
  quiet tar -xzf "$ROOT/next.tgz" -C "$ROOT/next" --strip-components 1; rm -f "${ROOT:?}/next.tgz"
  cd "$ROOT/next"
  # The same parts as last time are copied, not downloaded again.
  if [ -d "$APP/node_modules" ] && cmp -s package-lock.json "$APP/package-lock.json"; then cp -cR "$APP/node_modules" node_modules
  else
    quiet npm ci --ignore-scripts --no-audit --no-fund --no-update-notifier
    # Only Studio's own Node needs its setup step; the database part would compile itself, though it comes ready-made.
    quiet npm rebuild node
  fi
  quiet npm run build; rm -rf "${ROOT:?}/next/.npm"
  # The browser reads forms ahead of time. Everything else works without it.
  quiet node_modules/node/bin/node node_modules/playwright/cli.js install chromium || say '  (An extra browser did not download. Studio works without it; the next update tries again.)'
}

print_sample() { # a made-up person's résumé: proves it works, and the first real one doesn't wait for fonts
  local t look; t=$(mktemp -d); printf 'Data Engineer\nPython, SQL and data pipelines. Build and run ETL jobs.\n' > "$t/example_jd.txt"
  for look in classic roomy compact; do
    quiet env STUDIO_KB="$ROOT/next/tests/fixtures/kb" STUDIO_TEMPLATE=$look NO_NET=1 node_modules/node/bin/node resume/generate.js "$t/example_jd.txt" "$t/$look" --no-polish || true # its checks may object to a made-up page
    [ -s "$t/$look/main.pdf" ] || return 1
  done
}

switch_over() {
  local d from="$ROOT/saved-data"
  if [ -d "$APP" ]; then
    # It lets a running application finish first, and holds new ones.
    quiet service uninstall || stop 'Studio is still filling in an application, so nothing was changed. Try again later.'
    STOPPED=1 from="$APP"
  fi
  for d in data artifacts; do
    if [ -d "$from/$d" ]; then rm -rf "${ROOT:?}/next/${d:?}"; cp -cRp "$from/$d" "$ROOT/next/$d"; fi
  done
  cd "$ROOT"
  if [ -d "$APP" ]; then rm -rf "${ROOT:?}/previous"; mv "$APP" "$ROOT/previous"; SWAPPED=1; fi
  mv "$ROOT/next" "$APP"
  quiet service install; wait_up
  SWAPPED='' STOPPED=''; rm -rf "${ROOT:?}/saved-data"
}

write_buttons() {
  printf '#!/bin/bash\nexec bash "$HOME/JobSearchStudio/app/install.sh" open\n' > "$ROOT/Open Studio.command"
  printf '#!/bin/bash\n%s\n' "$LINE" > "$ROOT/Update Studio.command"
  printf '#!/bin/bash\nexec bash "$HOME/JobSearchStudio/app/install.sh" uninstall\n' > "$ROOT/Uninstall Studio.command"
  chmod +x "$ROOT/Open Studio.command" "$ROOT/Update Studio.command" "$ROOT/Uninstall Studio.command"
}

install_studio() {
  check_mac
  mkdir -p "$ROOT"; touch "$ROOT/.studio"
  mkdir "$ROOT/.busy" 2> /dev/null || stop "Studio is already being installed in another window. If it isn't (the Mac was switched off half way), paste this, then the first line again:" "  rmdir ~/JobSearchStudio/.busy"
  LOCK="$ROOT/.busy"; : > "$LOG"
  # An update cut off between its two moves (a power cut) left the working version in previous/.
  if [ ! -d "$APP" ] && [ -d "$ROOT/previous" ]; then mv "$ROOT/previous" "$APP"; fi
  local what=Installing
  if [ -d "$APP" ]; then what=Updating; elif answers; then stop "Another copy of Studio is already running on this Mac, at $PAGE. Stop it, then paste the line again."; fi
  say '' "$what JobSearch Studio" 'It takes a few minutes. Leave this window open.' ''
  step '1 of 4  Getting the tools Studio needs'; get_tools
  step '2 of 4  Getting Studio'; get_studio
  step '3 of 4  Printing a made-up résumé, to check it works on this Mac'; print_sample
  step '4 of 4  Starting Studio'; switch_over; write_buttons
  DOING=''
  say '' "Done. Studio is open in your browser: $PAGE" 'It starts by itself when you log in. You can close this window.' 'To open it again: in your home folder, JobSearchStudio, then Open Studio.'
  open_page
}

open_page() { [ -n "${STUDIO_NO_OPEN:-}" ] || open "$PAGE" || true; }
open_studio() {
  if ! answers; then
    say 'Starting Studio…'; service install > /dev/null
    LOG=/dev/null; wait_up || stop "Studio didn't start. Double-click Update Studio, in the same folder. What went wrong is at the end of $APP/data/studio.log."
  fi
  open_page
}

uninstall_studio() {
  [ -e "$ROOT/.studio" ] || stop 'Studio is not installed here.'
  local a='' k
  say 'This removes Studio from this Mac.' '' 'Your data (résumés, answers, applications) can stay, for if you install Studio again.' ''
  say '  Press Return to remove Studio and KEEP your data.' '  Type DELETE to delete your data too. That cannot be undone.' '  Close this window to change nothing.' ''
  read -r a || stop 'Nothing was removed.'
  [ -z "$a" ] || [ "$a" = DELETE ] || stop 'Nothing was removed.'
  if [ -d "$APP" ]; then service uninstall > /dev/null || stop 'Studio is still filling in an application, so nothing was removed. Try again later.'; fi
  cd "$HOME"
  if [ "$a" = DELETE ]; then
    for k in $KEYS; do security delete-generic-password -s "jobsearch-studio-app.$k" > /dev/null 2>&1 || true; done
    rm -rf "${HOME:?}/JobSearchStudio"
    say 'Removed, with your data.'
  else
    if [ -d "$APP" ]; then
      mkdir -p "$ROOT/saved-data"
      for k in data artifacts; do if [ -d "$APP/$k" ]; then mv "$APP/$k" "$ROOT/saved-data/$k"; fi; done
    fi
    rm -rf "${ROOT:?}/app" "${ROOT:?}/tools" "${ROOT:?}/previous" "${ROOT:?}/next" "${ROOT:?}/install.log"
    rm -f "${ROOT:?}/Open Studio.command" "${ROOT:?}/Update Studio.command" "${ROOT:?}/Uninstall Studio.command"
    say "Removed. Your data is in $ROOT/saved-data. Installing Studio again picks it up."
  fi
  say 'In Chrome, remove the extension too: chrome://extensions, then Remove under JobSearch Studio.'
}

main() {
  trap finish EXIT
  case "${1:-}" in
    '') install_studio ;;
    open) open_studio ;;
    uninstall) uninstall_studio ;;
    *) say 'Use: install.sh, install.sh open or install.sh uninstall'; exit 2 ;;
  esac
}
main "$@"; exit
