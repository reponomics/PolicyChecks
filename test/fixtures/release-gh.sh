#!/usr/bin/env bash
set -euo pipefail

# A filesystem-backed release service for exercising the workflow's shell step.
[[ "$1" == release ]] || exit 2
command=$2
shift 3 # release, command, tag
state=$RELEASE_TEST_STATE
failure=${RELEASE_TEST_FAILURE:-}

case "$command" in
  view)
    [[ "$failure" != view ]] || exit 1
    cat "$state/is-draft"
    ;;
  upload)
    echo upload >> "$state/mutations"
    [[ $(cat "$state/is-draft") == true ]] || exit 1
    clobber=false
    for argument in "$@"; do
      if [[ "$argument" == --clobber ]]; then clobber=true; fi
    done
    for asset in "$@"; do
      [[ "$asset" != --* ]] || break
      destination="$state/assets/$(basename "$asset")"
      [[ ! -e "$destination" || "$clobber" == true ]] || exit 1
      cp "$asset" "$destination"
      [[ "$failure" != upload-after-first ]] || exit 1
    done
    ;;
  edit)
    echo edit >> "$state/mutations"
    [[ "$failure" != edit-before ]] || exit 1
    echo false > "$state/is-draft"
    [[ "$failure" != edit-after ]] || exit 1
    ;;
  download)
    patterns=()
    while (( $# )); do
      case "$1" in
        --pattern) patterns+=("$2"); shift 2 ;;
        --dir) destination=$2; shift 2 ;;
        --repo) shift 2 ;;
        *) exit 2 ;;
      esac
    done
    for pattern in "${patterns[@]}"; do
      cp "$state/assets/$pattern" "$destination/$pattern"
    done
    ;;
  *) exit 2 ;;
esac
