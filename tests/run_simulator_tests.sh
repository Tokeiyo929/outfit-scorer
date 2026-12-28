#!/bin/bash
set -euo pipefail
udid=$1
bundle=xyz.tuqingyu.outfit
container=$(xcrun simctl get_app_container "$udid" "$bundle" data)
dir="$container/tmp/diagnostics"
mkdir -p screenshots
wait_for() {
    for ((i=0;i<200;i++)); do
        if [[ -f "$dir/failure" ]]; then cat "$dir/failure"; exit 1; fi
        if [[ -f "$dir/$1" ]]; then return; fi
        sleep 0.25
    done
    echo "Timed out waiting for $1"
    exit 1
}

for mode in autoTest autoSmoke; do
    if [[ -d "$dir" ]]; then mv "$dir" "$container/tmp/previous-$mode-$$"; fi
    xcrun simctl launch --terminate-running-process "$udid" "$bundle" "-$mode" -AppleLanguages '(zh-Hans)' -AppleLocale zh_CN
    if [[ "$mode" == autoSmoke ]]; then
        for name in ideas home suggestions crop analysis wardrobe garment add-item add-idea preview history edit stats fitting result; do
            wait_for "now-$name"
            xcrun simctl io "$udid" screenshot "screenshots/$name.png"
            touch "$dir/ack-$name"
        done
    fi
    wait_for done
    echo "$mode passed"
done
