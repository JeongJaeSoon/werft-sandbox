# Contributing

이 저장소는 agent-platform의 GitHub 연동(clone·승인 push·PR) 점검용 테스트 저장소입니다.

## 브랜치 이름

- 에이전트가 만드는 브랜치는 `agent/<session-id>` 또는 `agent/<session-id>-<branch>` 형식을 따릅니다.
- 사람이 만드는 브랜치는 `<type>/<짧은-설명>` 형식을 권장합니다. (`docs/`, `feat/`, `fix/`, `ci/`)
- 소문자, 숫자, 하이픈만 사용합니다.
- `main`에 직접 push하지 않고 PR로 반영합니다.

## PR 작성

- 제목은 `<type>: <요약>` 형식을 씁니다. (예: `docs: README 제목 변경`)
- 본문에는 변경 내용과 이유, 확인 방법을 적습니다.
- 하나의 PR에는 하나의 목적만 담습니다.
- `main`에는 squash merge로 반영합니다.

## 리뷰

- 병합 전에 최소 한 명이 확인합니다.
- 리뷰 코멘트는 해결하거나 답한 뒤 병합합니다.

## CI 확인

- 현재 워크플로(`sandbox-dispatch`, `sandbox-other`)는 `workflow_dispatch`로 수동 실행하는 echo 작업이며, PR에서 자동 실행되지 않습니다.
- 워크플로를 바꾸는 PR은 해당 워크플로를 수동 실행해 결과를 PR에 적습니다.
- 병합 전 Actions 탭과 PR의 체크 상태에서 실패가 없는지 확인합니다.
