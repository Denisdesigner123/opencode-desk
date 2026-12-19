#!/usr/bin/env bash
set -euo pipefail
umask 077
export GIT_TERMINAL_PROMPT=0
fail() { echo "$*" >&2; exit 1; }
base=${XDG_CONFIG_HOME:-$HOME/.config}/opencode
state=${XDG_STATE_HOME:-$HOME/.local/state}/opencode-desk
root=$base/plugins
node -e 'try {
  const [receipt,config]=process.argv.slice(1).map(p=>JSON.parse(require("fs").readFileSync(p)))
  if(!receipt.added.length || !["desk","desk-core","desk-footer"].every(d=>config.plugins.includes("./plugins/"+d)))process.exit(1)
} catch {process.exit(1)}' "$base/.opencode-desk-install.json" "$base/opencode.json" || fail 'Desk inactive; update skipped'
[[ $(git branch --show-current) == main && -z $(git rev-parse --show-prefix) ]] || fail 'Run from the root of the main checkout'
mkdir -p "$state/backups"
mkdir "$state/update.lock" || fail 'Update locked'
changed=()
finish() {
  local rc=$? f
  trap - EXIT
  set +e
  if ((rc && ${#changed[@]})); then
    for f in "${changed[@]}"; do
      cp "$backup/$f" "$root/$f" || echo "Restore manually: $backup/$f" >&2
    done
  fi
  rmdir "$state/update.lock"
  exit "$rc"
}
trap finish EXIT
trap 'exit 1' INT TERM HUP
clean() { local status; status=$(git status --porcelain --untracked-files=all) || exit 1; [[ -z $status ]] || fail 'Local checkout changes; stopping'; }
clean
old=$(git rev-parse HEAD)
git fetch --no-tags --no-recurse-submodules https://github.com/Denisdesigner123/opencode-desk.git refs/heads/main
new=$(git rev-parse --verify 'FETCH_HEAD^{commit}')
[[ $# == 0 || $1 == "$new" ]] || fail 'New revision available; check again before updating'
git merge-base --is-ancestor "$old" "$new" || fail 'History diverged; stopping'
[[ $old != "$new" ]] || { echo 'Already current'; exit 0; }
files=(desk/package.json desk/gui/plugin.toml desk/gui/init.js desk-core/package.json desk-core/index.ts desk-footer/plugin.toml desk-footer/init.js)
for dir in "$root" "$root/desk" "$root/desk/gui" "$root/desk-core" "$root/desk-footer"; do
  [[ -d $dir && ! -L $dir ]] || fail 'Unexpected plugin directory'
done
for f in "${files[@]}"; do
  src=${f/#desk-footer\//footer/}
  [[ -f $root/$f && ! -L $root/$f ]] && cmp -s "$src" "$root/$f" || fail "Local plugin changes: $f"
  [[ $(git ls-tree "$new" -- "$src") == '100644 blob '* ]] || fail "Manual upgrade required: $src"
done
backup=$(mktemp -d "$state/backups/$old.XXXXXXXX")
echo "Backup: $backup"
for f in "${files[@]}"; do
  mkdir -p "$backup/$(dirname "$f")"
  cp "$root/$f" "$backup/$f"
  cmp "$root/$f" "$backup/$f"
done
clean
[[ $(git rev-parse HEAD) == "$old" ]] || fail 'Checkout changed'
for f in "${files[@]}"; do
  src=${f/#desk-footer\//footer/}
  git diff --quiet "$old" "$new" -- "$src" && continue
  tmp=$(mktemp "$root/$f.new.XXXXXXXX")
  git show "$new:$src" > "$tmp"
  cmp "$src" "$root/$f"
  changed+=("$f")
  mv "$tmp" "$root/$f"
  git show "$new:$src" | cmp - "$root/$f"
done
git merge --ff-only "$new"
changed=()
echo "Desk updated: $new"
