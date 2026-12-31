"""작업 보드(dispatch-board 플러그인, ~/.claude/board.json)에 카드 한 장을 넣는다.

python3 -I add_board_card.py --title "<제목>" --body-file <메모 파일> --project <프로젝트> [--column todo]

플러그인 server/board.ts 의 newCard 와 같은 모양으로 넣는다. 플러그인은 요청마다 파일을 다시 읽으므로
바로 보드에 보인다. 임시 파일에 쓰고 rename 해 반쯤 쓴 파일이 읽히지 않게 한다.
출력: 만든 카드 id 한 줄. 끝나지 않은 같은 제목 카드가 그 프로젝트에 있으면 만들지 않고 그 id 를 낸다(루틴이 도중에 끊겨 다시 돌아도 두 장이 되지 않게).
"""
import argparse
import json
import os
import sys
import uuid
from datetime import datetime, timezone

BOARD = os.path.expanduser("~/.claude/board.json")
COLUMNS = {"backlog", "todo", "doing", "review", "done"}
# 프로젝트마다 카드에 적는 repo 표시. 프로필의 scripts.boardRepos 가 정하고, 없으면 프로젝트 이름이다.
try:
    with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "config.json"), encoding="utf-8") as f:
        REPOS = json.load(f).get("boardRepos", {})
except OSError:
    REPOS = {}

p = argparse.ArgumentParser()
p.add_argument("--title", required=True)
p.add_argument("--body-file", required=True)
p.add_argument("--column", default="todo", choices=sorted(COLUMNS))
p.add_argument("--project", required=True)
a = p.parse_args()

with open(a.body_file, encoding="utf-8") as f:
    body = f.read().strip()
with open(BOARD, encoding="utf-8") as f:
    board = json.load(f)

same = [c for c in board["cards"] if c.get("title") == a.title.strip() and c.get("project") == a.project and c.get("column") != "done"]
if same:
    print("같은 제목의 카드가 이미 있어 만들지 않았습니다.", file=sys.stderr)
    print(same[0]["id"])
    sys.exit()

now = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
card = {
    "id": str(uuid.uuid4()),
    "title": a.title.strip(),
    "body": body,
    "column": a.column,
    "sessionId": None,
    "autoTitle": False,
    "pinned": False,
    "repo": REPOS.get(a.project, a.project),
    "project": a.project,
    "projectManual": True,
    "attachments": [],
    "createdAt": now,
    "updatedAt": now,
}

# 칸의 맨 끝에 넣는다. cards 배열 순서가 곧 칸 안 순서다.
cards = board["cards"]
in_column = [i for i, c in enumerate(cards) if c.get("column") == a.column]
cards.insert(in_column[-1] + 1 if in_column else len(cards), card)

tmp = BOARD + ".triage.tmp"
with open(tmp, "w", encoding="utf-8") as f:
    f.write(json.dumps(board, ensure_ascii=False, indent=2) + "\n")
os.replace(tmp, BOARD)
print(card["id"])
