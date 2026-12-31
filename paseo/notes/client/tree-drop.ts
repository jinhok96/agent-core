/*
 * 사이드바 끌어 놓기의 놓일 자리 계산. 화면과 떼어 둔 순수 함수라 시험할 수 있다.
 * 선(보이는 표시)과 실제로 놓이는 자리를 같은 계산에서 함께 만든다(둘이 어긋나지 않게).
 *
 * - 폴더 행 가운데 절반 위: 그 폴더 안(맨 끝).
 * - 그 밖: 보이는 행들 사이의 틈 가운데 포인터에 가장 가까운 틈. 그 틈에 놓을 수 있는 깊이가 여럿이면
 *   (펼친 폴더의 마지막 항목 아래처럼) 끄는 항목의 지금 깊이에서 시작해, 끌기 시작한 뒤 가로로 움직인 만큼
 *   (INDENT 하나마다 한 단계) 깊이를 고른다. 잡은 자리와 상관없이 가로로 안 움직이면 지금 깊이를 지킨다.
 *   선의 들여쓰기도 그 깊이를 따른다.
 */

export type DropRow = { path: string; kind: "folder" | "page"; expanded: boolean; y: number; height: number };
export type DropTarget =
  | { kind: "into"; folder: string }
  | { kind: "between"; parent: string; index: number; lineY: number; depth: number };

/** 행 안 내용이 깊이 하나마다 들어가는 폭과 깊이 0 의 시작 x. sidebar.tsx 의 Row 여백과 같다. */
export const INDENT = 14;
export const BASE_X = 6 + 8;

function parentOf(path: string) {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i);
}

function depthOf(path: string) {
  return path.split("/").length - 1;
}

/** path 의 조상 가운데 깊이가 depth 인 것(자기 자신 포함). */
function ancestorAt(path: string, depth: number) {
  return path.split("/").slice(0, depth + 1).join("/");
}

/**
 * rows: 지금 보이는 행(위에서 아래 순서, y·height 는 목록 안 위치). entries: 트리 전체(사이드바 순서).
 * dx: 끌기 시작한 뒤 포인터가 가로로 움직인 거리. y: 목록 안 포인터 높이. dragged: 끄는 항목 경로.
 */
export function computeDrop(rows: DropRow[], entries: { path: string }[], dragged: string, dx: number, y: number): DropTarget | null {
  if (rows.length === 0) return null;
  const inside = (p: string) => p === dragged || p.startsWith(`${dragged}/`);

  // 1) 폴더 행 가운데: 그 폴더 안.
  for (const row of rows) {
    if (y < row.y || y > row.y + row.height) continue;
    const rel = (y - row.y) / row.height;
    if (row.kind === "folder" && rel > 0.25 && rel < 0.75) return inside(row.path) ? null : { kind: "into", folder: row.path };
    break;
  }

  // 2) 가장 가까운 틈. 끄는 항목(과 그 안)은 빠질 자리라 틈을 이루지 않는다. 그 행이 남아 있으면 바로 위 틈의 깊이를
  //    자기 깊이로 묶어, 폴더 안 항목을 제자리에서 왼쪽으로 끌어도 폴더 밖으로 뺄 수 없었다.
  //    빠진 자리의 위·아래 틈은 하나로 합쳐, 빠진 자리 전체(펼친 폴더면 그 안까지)를 그 틈으로 본다.
  //    틈 i 는 rest[i-1] 과 rest[i] 사이(마지막은 맨 아래)이고 [top, bottom] 범위를 가진다(보통은 한 점).
  const rest = rows.filter((r) => !inside(r.path));
  if (rest.length === 0) return null;
  const gaps: { top: number; bottom: number }[] = [];
  for (let i = 0; i <= rest.length; i++) {
    // 맨 위·맨 아래 틈은 빠진 자리가 목록 끝에 있어도 그 자리까지 덮는다.
    const top = i > 0 ? rest[i - 1].y + rest[i - 1].height : rows[0].y;
    const bottom = i < rest.length ? rest[i].y : rows[rows.length - 1].y + rows[rows.length - 1].height;
    gaps.push({ top, bottom });
  }
  const dist = (g: { top: number; bottom: number }) => (y < g.top ? g.top - y : y > g.bottom ? y - g.bottom : 0);
  let gap = 0;
  for (let i = 1; i < gaps.length; i++) if (dist(gaps[i]) < dist(gaps[gap])) gap = i;
  const above = gap > 0 ? rest[gap - 1] : null;
  const below = gap < rest.length ? rest[gap] : null;
  const lineY = gaps[gap].top;

  // 3) 그 틈에 놓을 수 있는 깊이 범위. 아래 행보다 얕을 수 없고, 위 행보다 깊을 수 없다(펼친 폴더면 그 안 첫 자리까지).
  const minDepth = below ? depthOf(below.path) : 0;
  const maxDepth = above ? depthOf(above.path) + (above.kind === "folder" && above.expanded ? 1 : 0) : 0;
  const wanted = depthOf(dragged) + Math.round(dx / INDENT);
  const depth = Math.max(minDepth, Math.min(maxDepth, wanted));

  // 4) 깊이에서 실제 자리(부모 폴더와 그 안 순서)를 정한다.
  let parent: string;
  let after: string | null; // 이 항목 바로 뒤에 놓는다. null 이면 부모의 맨 앞.
  if (!above) {
    parent = below ? parentOf(below.path) : "";
    after = null;
  } else if (above.kind === "folder" && above.expanded && depth === depthOf(above.path) + 1) {
    parent = above.path;
    after = null;
  } else {
    const anchor = ancestorAt(above.path, depth);
    parent = parentOf(anchor);
    after = anchor;
  }
  if (inside(parent)) return null;

  // 끄는 항목을 뺀 형제 목록에서의 자리.
  const siblings = entries.filter((e) => parentOf(e.path) === parent && e.path !== dragged).map((e) => e.path);
  const index = after === null ? 0 : siblings.indexOf(after) + 1;
  return { kind: "between", parent, index, lineY, depth };
}
