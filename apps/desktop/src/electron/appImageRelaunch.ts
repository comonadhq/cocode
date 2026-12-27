// Inheriting AppImage's keepalive pipe leaves the previous FUSE mount alive.
// Bash can close multi-digit descriptors, and `-p` skips startup code from BASH_ENV.
export const CLOSE_INHERITED_FDS_THEN_EXEC =
  'for fd in /proc/self/fd/*; do fd=${fd##*/}; case $fd in *[!0-9]*|[012]) ;; *) eval "exec $fd>&-" ;; esac; done; exec "$@"';
