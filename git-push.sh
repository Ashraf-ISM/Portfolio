#!/usr/bin/env bash
# Commit current changes and push cleanly to the Well-log branch (and keep main in sync).
# Usage:
#   ./git-push.sh "Your commit message"
#   ./git-push.sh            # prompts for a commit message if there are changes

set -euo pipefail

TARGET_BRANCH="Well-log"
CURRENT_BRANCH="$(git rev-parse --abbrev-ref HEAD)"
COMMIT_MSG="${1:-}"

echo "Current branch: ${CURRENT_BRANCH}"

# 1. Stage and commit any local changes (skip if working tree is clean)
if [[ -n "$(git status --porcelain)" ]]; then
  if [[ -z "${COMMIT_MSG}" ]]; then
    read -r -p "Commit message: " COMMIT_MSG
  fi
  if [[ -z "${COMMIT_MSG}" ]]; then
    COMMIT_MSG="Update portfolio ($(date +%Y-%m-%d))"
  fi

  git add -A
  git commit -m "${COMMIT_MSG}"
else
  echo "Working tree clean — nothing new to commit."
fi

# 2. Fetch latest remote refs
echo "Fetching origin..."
git fetch origin

# 3. If we're on another branch (e.g. main), push it and merge into Well-log
if [[ "${CURRENT_BRANCH}" != "${TARGET_BRANCH}" ]]; then
  if git show-ref --verify --quiet "refs/remotes/origin/${CURRENT_BRANCH}"; then
    git merge --no-edit "origin/${CURRENT_BRANCH}" || {
      echo "Merge conflict on ${CURRENT_BRANCH}. Resolve conflicts, commit, and re-run."
      exit 1
    }
  fi
  git push origin "${CURRENT_BRANCH}"

  echo "Switching to ${TARGET_BRANCH} and merging ${CURRENT_BRANCH}..."
  git checkout "${TARGET_BRANCH}"
  if git show-ref --verify --quiet "refs/remotes/origin/${TARGET_BRANCH}"; then
    git merge --no-edit "origin/${TARGET_BRANCH}"
  fi
  git merge --no-edit "${CURRENT_BRANCH}"
else
  if git show-ref --verify --quiet "refs/remotes/origin/${TARGET_BRANCH}"; then
    git merge --no-edit "origin/${TARGET_BRANCH}" || {
      echo "Merge conflict on ${TARGET_BRANCH}. Resolve conflicts, commit, and re-run."
      exit 1
    }
  fi
fi

# 4. Push Well-log and keep main in sync (Netlify production builds from main)
echo "Pushing ${TARGET_BRANCH} to origin..."
git push origin "${TARGET_BRANCH}"

if [[ "${CURRENT_BRANCH}" == "${TARGET_BRANCH}" ]]; then
  echo "Syncing main with ${TARGET_BRANCH}..."
  git checkout main
  if git show-ref --verify --quiet "refs/remotes/origin/main"; then
    git merge --no-edit origin/main
  fi
  git merge --no-edit "${TARGET_BRANCH}"
  git push origin main
  git checkout "${TARGET_BRANCH}"
else
  git checkout "${CURRENT_BRANCH}"
fi

echo "Done! Both Well-log and main are synced and pushed to origin."
