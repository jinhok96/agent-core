# 프로필의 규칙을 core 로 올리기

기준은 「회사와 컴퓨터가 바뀌어도 맞는가」입니다. 그렇고 사용자가 올리자고 한 것만 올립니다.

```mermaid
flowchart LR
  A[promote] --> B{계정·금지어}
  B -- 걸림 --> X[멈춤]
  B -- 통과 --> C[작은 모델의 의미 검사]
  C --> D{사용자 승인}
  D -- 승인 --> E[promote --approve]
  E --> F[PR·머지]
  F --> G[프로필에서 pin]
  G --> H[apply]
```

1. core 의 작업 브랜치(워크트리)에서 옮깁니다. 파일이나 폴더를 통째로 올리면 경로를 적고, 문장만 올리거나 이미 있는 core 파일을 고칠 때는 직접 고쳐 `git add` 한 뒤 경로 없이 돌립니다.

   ```bash
   node bin/agent-core.mjs promote --profile ../my-profile skills/tidy
   node bin/agent-core.mjs promote --profile ../my-profile
   ```

   특정 LLM 서비스에만 뜻이 있는 스킬·스크립트는 `--service` 를 붙여 `adapters/<서비스>/` 로 올립니다.
2. 나온 내용과 `git diff --cached` 를 사용자에게 보이고 승인을 받습니다. **에이전트가 스스로 승인하지 않습니다.**
   의미 검사는 금지어 목록에 없는 회사·개인 내용을 찾는 보조 검사입니다. 「없음」이 나와도 승인을 건너뛰지 않고, 변경은 그 LLM 서비스로 보내집니다.
3. 승인받은 값으로 커밋합니다. 그사이 내용이 바뀌었으면 멈춥니다.

   ```bash
   node bin/agent-core.mjs promote --approve <값> --message "<제목>"
   ```

4. 푸시해 PR 을 엽니다. PR 본문은 아무 훅도 보지 않으므로 회사·개인 정보가 없는지 직접 확인합니다.
5. 머지되면 프로필의 core 버전을 올립니다. core 와 똑같은 파일은 프로필에서 지우고, 새 버전으로 합쳐지지 않으면 프로필을 고치지 않고 이유를 알립니다. 프로필에 남긴 문장이 core 와 겹치면 직접 지웁니다.

   ```bash
   node bin/agent-core.mjs pin --profile ../my-profile
   ```

6. 프로필을 커밋하고 `plan` 으로 달라질 것을 본 뒤 `apply` 합니다. 프로필을 PR 로 고치면 5번을 워크트리에서 하고, 머지한 뒤 원본 체크아웃을 `git pull --ff-only` 로 맞추고 `apply` 합니다.

머지하기 전에 프로필에서 먼저 지우지 않습니다. 프로필은 고정한 버전의 core 를 쓰므로 그사이 규칙이 사라집니다.
