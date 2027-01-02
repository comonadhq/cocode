#!/bin/sh
# Installs the CoCode CLI from a CoCode release archive. Needs only sh, tar,
# sha256sum or shasum, and curl or wget; no Node, npm, or compiler.
#
#   curl -fsSL https://code.comonad.co.uk/install.sh | sh
#
# Environment:
#   COCODE_ACCESS_TOKEN      required: your CoCode sign-in token. Sign in at
#                            https://code.comonad.co.uk and copy the install
#                            command shown there; it includes a short-lived token.
#   COCODE_VERSION           exact version to install (default: newest release)
#   COCODE_HOME              CoCode home directory (default: ~/.cocode)
#   COCODE_RELEASES_URL      release feed (default: https://code.comonad.co.uk/releases)
#
# This script is a public bootstrap only. Releases come from the
# comonadhq/cocode repository through the hosted release feed, which serves
# signed-in allowed users only and redirects each download to GitHub. Release
# archives exist for macOS on Apple silicon and for Linux x64 and arm64 with glibc.
#
# The archive is unpacked into $COCODE_HOME/runtime/versions/<version>, the
# same layout `cocode service install` uses, so the service reuses this download
# instead of fetching the release again.
set -eu

releases_url="${COCODE_RELEASES_URL:-https://code.comonad.co.uk/releases}"
releases_url="${releases_url%/}"
base_url="${releases_url}/download"
cocode_home="${COCODE_HOME:-$HOME/.cocode}"
# A quoted value or a service file leaves `~` for us to expand, as the server does.
case "$cocode_home" in "~" | "~/"*) cocode_home="$HOME${cocode_home#"~"}" ;; esac
case "$cocode_home" in
  /*) ;;
  *)
    # Preserve cwd's trailing newlines; trim only pwd's newline and the sentinel.
    cocode_cwd="$(pwd -P && printf .)"
    cocode_home="${cocode_cwd%??}/$cocode_home"
    ;;
esac
bin_dir="${COCODE_INSTALL_BIN_DIR:-$HOME/.local/bin}"
# Trailing slashes would put `//` in the paths the cocode command guard compares.
while [ "${cocode_home%/}" != "$cocode_home" ] && [ "$cocode_home" != / ]; do cocode_home="${cocode_home%/}"; done
while [ "${bin_dir%/}" != "$bin_dir" ] && [ "$bin_dir" != / ]; do bin_dir="${bin_dir%/}"; done
# Absolute, so the PATH hint never adds a folder that changes with the working directory.
case "$bin_dir" in /*) ;; *) bin_dir="$PWD/$bin_dir" ;; esac

fail() {
  printf '\ncocode install: %s\n' "$1" >&2
  exit 1
}

case "$releases_url" in
  https://* | http://localhost | http://localhost[:/]* | http://127.0.0.1 | http://127.0.0.1[:/]* | "http://[::1]" | "http://[::1]"[:/]*) ;;
  *) fail "COCODE_RELEASES_URL must be an https URL, or http on localhost, not \"$releases_url\"" ;;
esac

# ANSI stays on stderr, so `curl ... | sh` still gets progress.
interactive=false
if [ -t 2 ] && [ "${TERM:-}" != dumb ]; then interactive=true; fi
reset= bold= muted= accent= green=
if "$interactive" && [ -z "${NO_COLOR:-}" ]; then
  reset="$(printf '\033[0m')"; bold="$(printf '\033[1m')"
  muted="$(printf '\033[2m')"; accent="$(printf '\033[94m')"; green="$(printf '\033[32m')"
fi
step() {
  if "$interactive"; then printf '\r\033[2K  %s%s%s' "$muted" "$1" "$reset" >&2
  else printf '  %s\n' "$1" >&2; fi
}
if "$interactive"; then
  printf '\n%s' "$bold" >&2
  printf '  %s\n' '██████████ ████████ ' >&2
  printf '  %s\n' '    ███       ▄██▀       CoCode' >&2
  printf '  %s%s     %sCLI installer%s\n' '    ███       ████▄ ' "$reset" "$muted" "$reset$bold" >&2
  printf '  %s\n' '    ███    ▄     ███' >&2
  printf '  %s\n' '    ███    ███████▀ ' >&2
  printf '%s\n' "$reset" >&2
fi
access_token="${COCODE_ACCESS_TOKEN:-}"
[ -n "$access_token" ] || fail "COCODE_ACCESS_TOKEN is not set; sign in at https://code.comonad.co.uk and copy the install command from there"
# Keep the token out of process arguments: curl reads the header from a private file.
umask 077
auth_header_file="$(mktemp)"
printf 'Authorization: Bearer %s\n' "$access_token" > "$auth_header_file"
trap 'rm -f "$auth_header_file"' EXIT
step "Finding your release..."

# Exit 44 on a 404 so callers can tell "no such asset" from a network failure.
fetch() {
  if command -v curl >/dev/null 2>&1; then
    status="$(curl -sSL -H "@${auth_header_file}" -w '%{http_code}' "$1" -o "$2")" || return 1
    case "$status" in
      2??) return 0 ;;
      401) fail "the release feed rejected your sign-in token; it may have expired, so copy a fresh install command from https://code.comonad.co.uk" ;;
      404) return 44 ;;
      *) printf 'GET %s returned HTTP %s\n' "$1" "$status" >&2; return 1 ;;
    esac
  elif command -v wget >/dev/null 2>&1; then
    wget -q --header="Authorization: Bearer ${access_token}" --server-response "$1" -O "$2" 2>"$2.headers" && rm -f "$2.headers" && return 0
    if grep -q ' 404 ' "$2.headers" 2>/dev/null; then rm -f "$2.headers"; return 44; fi
    cat "$2.headers" >&2; rm -f "$2.headers"; return 1
  else
    fail "curl or wget is required"
  fi
}

mb() {
  tenths=$((($1 * 10 + 524288) / 1048576))
  printf '%s.%s' "$((tenths / 10))" "$((tenths % 10))"
}
# Poll the file written by the downloader; no progress-output parsing or extra request.
download() {
  if ! "$interactive"; then fetch "$1" "$2"; return; fi
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL -H "@${auth_header_file}" -D "$2.headers" "$1" -o "$2" 2>"$2.errors" &
  else
    wget -q --header="Authorization: Bearer ${access_token}" --server-response "$1" -O "$2" 2>"$2.headers" &
  fi
  download_pid=$!
  previous=-1
  cr="$(printf '\r')"
  while kill -0 "$download_pid" 2>/dev/null; do
    bytes=0; total=0
    if [ -f "$2" ]; then bytes="$(wc -c < "$2")"; fi
    if [ -f "$2.headers" ]; then
      while read -r key value; do
        case "$key" in
          HTTP/*) total=0 ;;
          [Cc]ontent-[Ll]ength:) total="${value%"$cr"}" ;;
        esac
      done < "$2.headers"
    fi
    case "$total" in ''|*[!0-9]*) total=0 ;; esac
    if [ "$bytes" -ne "$previous" ]; then
      if [ "$total" -gt 0 ]; then
        percent=$((bytes * 100 / total)); [ "$percent" -le 100 ] || percent=100
        filled=$((percent * 32 / 100)); bar=; rest=; n=0
        while [ "$n" -lt 32 ]; do
          if [ "$n" -lt "$filled" ]; then bar="${bar}■"; else rest="${rest}·"; fi
          n=$((n + 1))
        done
        printf '\r\033[2K  %s%s%s%s%s %3d%%  %s%s / %s MB%s' "$accent" "$bar" "$reset$muted" "$rest" "$reset" "$percent" "$muted" "$(mb "$bytes")" "$(mb "$total")" "$reset" >&2
      else
        printf '\r\033[2K  %sDownloading%s  %s MB' "$muted" "$reset" "$(mb "$bytes")" >&2
      fi
      previous="$bytes"
    fi
    sleep 0.1
  done
  result=0; wait "$download_pid" || result=$?
  download_pid=
  if [ "$result" -ne 0 ]; then
    printf '\n' >&2
    if [ -f "$2.errors" ]; then cat "$2.errors" >&2; else cat "$2.headers" >&2; fi
    return "$result"
  fi
  size="$(mb "$(wc -c < "$2")")"
  printf '\r\033[2K  %s■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■■%s 100%%  %s%s / %s MB%s\n' "$accent" "$reset" "$muted" "$size" "$size" "$reset" >&2
  rm -f "$2.headers" "$2.errors"
}

case "$(uname -s)" in
  Darwin) platform="darwin" ;;
  Linux) platform="linux" ;;
  *) fail "CoCode ships a CLI only for macOS on Apple silicon and Linux; $(uname -s) is not supported" ;;
esac
case "$(uname -m)" in
  arm64 | aarch64) arch="arm64" ;;
  x86_64 | amd64) arch="x64" ;;
  *) fail "CoCode ships a CLI only for arm64 and x64; $(uname -m) is not supported" ;;
esac
if [ "$platform" = darwin ] && [ "$arch" = x64 ]; then
  fail "CoCode only ships a CLI for macOS on Apple silicon; $(uname -m) is not supported"
fi
if [ "$platform" = linux ] && ldd --version 2>&1 | grep -qi musl; then
  fail "the Linux CLI needs glibc; musl systems such as Alpine are not supported"
fi
command -v tar >/dev/null 2>&1 || fail "tar is required"
if command -v sha256sum >/dev/null 2>&1; then
  checksum() { sha256sum < "$1" | cut -d' ' -f1; }
elif command -v shasum >/dev/null 2>&1; then
  checksum() { shasum -a 256 < "$1" | cut -d' ' -f1; }
else
  fail "sha256sum or shasum is required"
fi

version="${COCODE_VERSION:-}"
version="${version#v}"
if [ -z "$version" ]; then
  tmp_latest="$(mktemp)"
  fetch "${releases_url}/latest" "$tmp_latest" || fail "could not find the latest CoCode release at ${releases_url}/latest"
  version="$(tr -d '[:space:]' < "$tmp_latest")"
  rm -f "$tmp_latest"
fi
case "$version" in
  */*) fail "not a CoCode release version: ${version}" ;;
  [0-9]*.[0-9]*.[0-9]*) ;;
  *) fail "not a CoCode release version: ${version}" ;;
esac

# True when release $1 (X.Y.Z) is newer than $2. macOS sort may lack -V.
newer_release() (
  IFS=.
  set -- $1 $2
  [ "$1" -eq "$4" ] || { [ "$1" -gt "$4" ]; exit; }
  [ "$2" -eq "$5" ] || { [ "$2" -gt "$5" ]; exit; }
  [ "$3" -gt "$6" ]
)
# An older cocode cannot open a database the desktop app's newer build has migrated, so the default
# run keeps the app's cocode command. A chosen version or channel still replaces it.
if [ -z "${COCODE_VERSION:-}${COCODE_CHANNEL:-}" ] &&
  [ "$(readlink "${bin_dir}/cocode" 2>/dev/null || true)" = "${cocode_home}/bin/cocode" ]; then
  # Under `curl | sh` stdin is this script, so the launcher must not read it.
  desktop_version="$(NO_COLOR=1 "${bin_dir}/cocode" --version </dev/null 2>/dev/null | sed -n 's/^cocode v\([0-9].*\)$/\1/p')"
  desktop_release="$(printf '%s\n' "$desktop_version" | sed -n 's/^\([0-9]\{1,\}\.[0-9]\{1,\}\.[0-9]\{1,\}\)\(-.*\)\{0,1\}$/\1/p')"
  # The default channel only finds plain X.Y.Z, which is newer than its own prereleases.
  if [ -n "$desktop_release" ] && newer_release "$desktop_release" "$version"; then
    if "$interactive"; then printf '\r\033[2K' >&2; fi
    printf '  Kept the cocode command from your desktop app: it runs %s, newer than %s.\n  To replace it anyway, set COCODE_CHANNEL=stable and run this again.\n\n' "$desktop_version" "$version" >&2
    case ":${PATH}:" in
      *":${bin_dir}:"* | *":${bin_dir}/:"*) ;;
      *) printf '  %s is not on your PATH yet. Add it in the desktop app under Settings > About > cocode command.\n\n' "$bin_dir" ;;
    esac
    exit 0
  fi
fi

stem="cocode-${version}-${platform}-${arch}"
archive="${stem}.tar.gz"
versions_dir="${cocode_home}/runtime/versions"
target_dir="${versions_dir}/${version}"

runtime_complete() {
  [ -f "${target_dir}/.install-complete" ] && [ "$(cat "${target_dir}/.install-complete")" = "$version" ]
}

publish_runtime() {
  # Passing the parent makes mv compute a single destination with the staged version's basename.
  if mv "$staged_version" "$versions_dir" 2>/dev/null || runtime_complete; then return; fi

  lock="${target_dir}.lock"
  if ! mkdir "$lock" 2>/dev/null; then
    if runtime_complete; then return; fi
    fail "another cocode is installing ${version}. If none is running, delete ${lock} and try again."
  fi
  publish_lock="$lock"
  if ! runtime_complete; then
    if [ -e "$target_dir" ] || [ -L "$target_dir" ]; then
      mv "$target_dir" "${staging}/incomplete" || fail "could not move the incomplete CoCode runtime"
    fi
    mv "$staged_version" "$versions_dir" 2>/dev/null ||
      runtime_complete || fail "could not publish CoCode ${version}"
  fi
  rmdir "$publish_lock"
  publish_lock=
}

if runtime_complete; then
  step "Version ${version} is already downloaded."
else
  mkdir -p "$versions_dir"
  staging="$(mktemp -d "${versions_dir}/.staging-XXXXXX")"
  staged_version="${staging}/${version}"
  download_pid=
  publish_lock=
  trap '[ -z "$download_pid" ] || { kill "$download_pid" 2>/dev/null || true; wait "$download_pid" 2>/dev/null || true; }; [ -z "$publish_lock" ] || rmdir "$publish_lock" || true; rm -rf "$staging" "$auth_header_file"' EXIT
  trap 'printf "\n" >&2; exit 130' INT
  trap 'printf "\n" >&2; exit 143' TERM

  if "$interactive"; then printf '\r\033[2K' >&2; fi
  printf '  %sInstalling%s CoCode %s%s%s\n\n' "$muted" "$reset" "$bold" "$version" "$reset" >&2
  step "Downloading..."
  fetch_status=0
  fetch "${base_url}/v${version}/SHA256SUMS" "${staging}/SHA256SUMS" || fetch_status=$?
  if [ "$fetch_status" -eq 44 ]; then
    fail "cocode ${version} not found, or it has no release archive for ${platform}-${arch}"
  elif [ "$fetch_status" -ne 0 ]; then
    fail "could not download the release checksums"
  fi
  expected="$(grep " \*\{0,1\}${archive}\$" "${staging}/SHA256SUMS" | cut -d' ' -f1)"
  [ -n "$expected" ] || fail "cocode ${version} has no release archive for ${platform}-${arch}"
  download "${base_url}/v${version}/${archive}" "${staging}/${archive}"

  step "Verifying the download..."
  actual="$(checksum "${staging}/${archive}")"
  [ "$actual" = "$expected" ] || fail "checksum mismatch for ${archive}"

  step "Extracting CoCode..."
  mkdir "$staged_version"
  tar -xzf "${staging}/${archive}" -C "$staged_version" --strip-components=1
  "${staged_version}/cocode" --version >/dev/null || fail "the downloaded executable does not run"
  printf '%s\n' "$version" > "${staged_version}/.install-complete"
  publish_runtime
  rm -rf "$staging"
  trap 'rm -f "$auth_header_file"' EXIT
fi

step "Setting up the cocode command..."
mkdir -p "$bin_dir"
nl='
'
launcher_head="#!/bin/sh${nl}exec '"
launcher_tail="' \"\$@\"${nl}"
launcher_script() {
  quoted="$(printf '%sx' "$1" | sed "s/'/'\\\\''/g")"
  printf '%s%s%s' "$launcher_head" "${quoted%x}" "$launcher_tail"
}
read_launcher_script() {
  [ -f "$1" ] && [ ! -L "$1" ] && [ "$(wc -c < "$1")" -le 4096 ] || return 0
  contents="$(cat "$1"; printf x)"
  contents="${contents%x}"
  case "$contents" in "$launcher_head"*"$launcher_tail") ;; *) return 0 ;; esac
  quoted="${contents#"$launcher_head"}"
  target="$(printf '%sx' "${quoted%"$launcher_tail"}" | sed "s/'\\\\''/'/g")"
  target="${target%x}"
  case "$target" in /*) ;; *) return 0 ;; esac
  [ "$(launcher_script "$target"; printf x)" = "${contents}x" ] && printf '%s' "$target"
  return 0
}
# Exactly <versions>/<version>/cocode ($1 under $2), never another program inside a version.
is_version_launcher() {
  case "$1" in "$2"/*) ;; *) return 1 ;; esac
  case "${1#"$2"/}" in */*/*) return 1 ;; */cocode) return 0 ;; *) return 1 ;; esac
}
slot_empty=true
if [ -e "${bin_dir}/cocode" ] || [ -L "${bin_dir}/cocode" ]; then
  slot_empty=false
  owned=false
  if [ -L "${bin_dir}/cocode" ]; then
    existing="$(readlink "${bin_dir}/cocode" 2>/dev/null || true)"
    case "$existing" in /*) ;; *) existing="${bin_dir}/${existing}" ;; esac
  else
    existing="$(read_launcher_script "${bin_dir}/cocode")"
  fi
  if [ -n "$existing" ]; then
    real_versions_dir="$(CDPATH='' cd -P -- "$versions_dir" && pwd)"
    existing_dir="$(CDPATH='' cd -P -- "$(dirname -- "$existing")" 2>/dev/null && pwd || true)"
    case "$existing" in
      */./* | */../* | */. | */..) ;;
      *)
        if is_version_launcher "$existing" "$versions_dir" || is_version_launcher "$existing" "$real_versions_dir" ||
          [ "$existing" = "${cocode_home}/bin/cocode" ]; then owned=true; fi
        ;;
    esac
    if [ -n "$existing_dir" ] && is_version_launcher "${existing_dir}/${existing##*/}" "$real_versions_dir"; then
      owned=true
    fi
  fi
  "$owned" || fail "another cocode is already at ${bin_dir}/cocode. Remove it and run this again, or run ${target_dir}/cocode directly."
fi
launcher_tmp="$(mktemp "${bin_dir}/.cocode.XXXXXX")"
trap 'rm -f "$auth_header_file" "$launcher_tmp"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
launcher_script "${target_dir}/cocode" > "$launcher_tmp"
chmod 755 "$launcher_tmp"
if "$slot_empty"; then
  if [ "$platform" = linux ]; then link_option=-T; else link_option=-h; fi
  if ! ln "$link_option" "$launcher_tmp" "${bin_dir}/cocode" 2>/dev/null; then
    [ "$(read_launcher_script "${bin_dir}/cocode")" = "${target_dir}/cocode" ] ||
      fail "could not write ${bin_dir}/cocode; something else was created there."
  fi
else
  if [ "$platform" = linux ]; then move_option=-T; else move_option=-h; fi
  mv -f "$move_option" "$launcher_tmp" "${bin_dir}/cocode"
fi
rm -f "$launcher_tmp"
trap 'rm -f "$auth_header_file"' EXIT
# Pruning keeps what this launcher points at; a background service cannot see bin_dir otherwise.
launcher="$(CDPATH='' cd -P -- "$bin_dir" && pwd)/cocode"
launchers="${cocode_home}/runtime/launchers"
grep -qxF "$launcher" "$launchers" 2>/dev/null || printf '%s\n' "$launcher" >> "$launchers"
if "$interactive"; then printf '\r\033[2K' >&2; fi
printf '  %sInstalled CoCode %s%s\n\n' "$green" "$version" "$reset" >&2
# The folder a shell reads its startup file from: $1 when set and safe to paste, else $2 when
# unset. A set but unsafe folder prints nothing, since the default would never be read.
read_from() {
  case "$1" in
    "") printf '%s' "$2" ;;
    /*) case "$1" in *[!A-Za-z0-9_./-]*) ;; *) printf '%s' "$1" ;; esac ;;
  esac
}
# A command to paste for zsh, Linux bash, or fish, like `cocode install` prints. macOS bash reads only
# one of several startup files, so no single file is safe to change there.
path_command=
path_rest="$bin_dir"
path_prefix=
case "$bin_dir" in "$HOME"/*) path_rest="${bin_dir#"$HOME"}" path_prefix='$HOME' ;; esac
case "$path_rest" in *[!A-Za-z0-9_./-]*) path_rest= ;; esac
if [ -n "$path_rest" ]; then
  # Last on PATH, so it never shadows another cocode.
  path_line="export PATH=\"\$PATH:${path_prefix}${path_rest}\""
  shell_name="${SHELL:-}"
  case "${shell_name##*/}" in
    zsh)
      # zsh reads .zshrc from ZDOTDIR when it is set; ~/.zshrc would never be read then.
      zsh_dir="$(read_from "${ZDOTDIR:-}" '~')"
      [ -z "$zsh_dir" ] || path_command="printf '\\n%s\\n' '${path_line}' >> ${zsh_dir}/.zshrc" ;;
    bash) [ "$platform" = darwin ] || path_command="printf '\\n%s\\n' '${path_line}' >> ~/.bashrc" ;;
    fish)
      # --path changes $PATH itself; fish_user_paths would go ahead of the system folders.
      config_dir="$(read_from "${XDG_CONFIG_HOME:-}" '~/.config')"
      fish_dir="${config_dir}/fish"
      [ -z "$config_dir" ] || path_command="mkdir -p ${fish_dir} && printf '\\n%s\\n' 'fish_add_path --append --path ${path_prefix}${path_rest}' >> ${fish_dir}/config.fish" ;;
  esac
fi
# A cocode earlier on PATH runs instead; the PATH command adds this folder last.
# A PATH entry with a trailing slash gives `dir//cocode`.
first_cocode="$(command -v cocode 2>/dev/null | tr -s / || true)"
case "$first_cocode" in "" | "${bin_dir}/cocode") first_cocode= ;; esac
if [ -n "$first_cocode" ]; then
  shown="$(printf '%sx' "${bin_dir}/cocode" | sed "s/'/'\\\\''/g")"
  printf "  Another cocode at %s runs first, so run %s'%s'%s to use this one.\\n\\n" "$first_cocode" "$bold" "${shown%x}" "$reset"
else
  case ":${PATH}:" in
    *":${bin_dir}:"* | *":${bin_dir}/:"*) printf '  Run %scocode up%s to connect this computer.\n\n' "$bold" "$reset" ;;
    *)
      if [ -n "$path_command" ]; then
        printf '  %s is not on your PATH yet. Add it with:\n\n    %s\n\n  Then open a new terminal and run %scocode up%s.\n\n' "$bin_dir" "$path_command" "$bold" "$reset"
      else
        printf '  Add %s to your PATH, then run %scocode up%s.\n\n' "$bin_dir" "$bold" "$reset"
      fi
      ;;
  esac
fi
