#!/usr/bin/env node
/*
디시인사이드 AI 활용 마이너 갤러리(ai_utilize) 수집. @gurumnyang/dcinside.js 의 공개 API 만 쓴다.

  fetch.cjs list <시작 YYYY-MM-DDTHH:MM> <끝 YYYY-MM-DDTHH:MM> <출력.tsv>
      [시작, 끝) 에 올라온 글 목록. 열: no 말머리 제목 시각 조회 추천 댓글 개념글(1/0)
  fetch.cjs view <no 목록 파일> <출력.jsonl>
      no 마다 본문 텍스트·본문 속 링크·긴 댓글 일부를 한 줄 JSON 으로. 댓글 작성자 정보는 남기지 않는다.

요청 사이에 간격을 둔다. 목록을 못 받거나 본문이 연속 3건 실패하면 차단으로 보고 종료 코드 3 으로 끝낸다.
view 는 그때까지 읽은 글을 남기고 출력 폴더에 표지(.blocked)를 만들며, 같은 폴더의 다음 view 는 요청 없이 3 으로 끝난다.
*/
const fs = require('fs');
const path = require('path');
const dc = require('@gurumnyang/dcinside.js');

const galleryId = 'ai_utilize';
const DELAY = 5000;
const MAX_PAGES = 300; // 한 쪽 약 95건, 누락일을 함께 모으면 7일 치까지 거슬러 올라간다
const MAX_FAILS = 3;
const MAX_COMMENTS = 10; // 글마다 긴 댓글부터
const MAX_COMMENT_LEN = 200;

class Blocked extends Error {}

// "2026-12-28 08:35:12" -> "2026-12-28T08:35"
const iso = (d) => d.replace(/\./g, '-').replace(' ', 'T').slice(0, 16);

async function crawl(start, end, boardType) {
  const found = new Map();
  for (let page = 1; page <= MAX_PAGES; page++) {
    // 모바일 파서(getPostList)는 지난 날 글에 시각을 주지 않아 PC 파서를 쓴다
    const items = (await dc.getPostListLegacy({ page, galleryId, boardType })).filter((p) => p.type !== 'notice' && /^\d+$/.test(p.id)); // 설문·광고 행은 글번호가 '-'
    await dc.delay(DELAY);
    // 중간에 빈 쪽이 오면 기간을 다 못 채운 것이므로 잘린 목록을 내지 않는다
    if (!items.length) throw new Blocked(`${boardType} 목록 ${page}쪽이 비었습니다`);
    for (const p of items) {
      const t = iso(p.date);
      if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(t)) throw new Error(`시각 형식이 다릅니다: ${p.date}`);
      if (t >= start && t < end) found.set(Number(p.id), p);
    }
    // 목록은 최신순이라 쪽의 가장 늦은 글이 시작보다 이르면 끝
    if (items.every((p) => iso(p.date) < start)) return found;
  }
  throw new Error(`${MAX_PAGES}쪽까지 ${start} 에 닿지 못했습니다`);
}

async function list(start, end, out) {
  const posts = await crawl(start, end, 'all');
  const best = await crawl(start, end, 'recommend');
  const lines = [...posts.keys()].sort((a, b) => a - b).map((no) => {
    const p = posts.get(no);
    return [no, p.subject, p.title.replace(/\s+/g, ' '), iso(p.date).slice(5).replace('T', ' '),
      p.count, p.recommend, p.replyCount, best.has(no) ? 1 : 0].join('\t') + '\n';
  });
  fs.writeFileSync(out, lines.join(''));
  console.log(`${posts.size}건 (개념글 ${lines.filter((l) => l.endsWith('\t1\n')).length}건) -> ${out}`);
}

// 긴 댓글 MAX_COMMENTS 개를 달린 순서대로
function pickComments(items = []) {
  const memos = items.map((c) => String(c.memo ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean);
  const longest = new Set(memos.map((_, i) => i).sort((a, b) => memos[b].length - memos[a].length).slice(0, MAX_COMMENTS));
  return memos.filter((_, i) => longest.has(i)).map((m) => m.slice(0, MAX_COMMENT_LEN));
}

async function view(nosFile, out) {
  const nos = (fs.readFileSync(nosFile, 'utf8').match(/\d+/g) || []).map(Number);
  const marker = path.join(path.dirname(path.resolve(out)), '.blocked');
  if (fs.existsSync(marker)) throw new Blocked('이 실행에서 이미 막혀 더 요청하지 않습니다');
  fs.writeFileSync(out, '');
  let fails = 0;
  for (const [i, no] of nos.entries()) {
    const url = `https://gall.dcinside.com/mgallery/board/view/?id=${galleryId}&no=${no}`;
    let post = null;
    let error = '본문을 받지 못했습니다';
    try {
      post = await dc.getPost({ galleryId, postNo: no, extractImages: true, retryCount: 1 });
    } catch (e) {
      error = e.message;
    }
    const row = post
      ? {
          no,
          url,
          title: post.title,
          body: post.content.replace(/\s+/g, ' ').trim().slice(0, 6000),
          images: post.images?.length ?? 0,
          links: [...new Set(post.content.match(/https?:\/\/[^\s<>"')]+/g) || [])].sort(),
          comments: pickComments(post.comments?.items),
        }
      : { no, url, error };
    fs.appendFileSync(out, JSON.stringify(row) + '\n'); // 중간에 꺼져도 읽은 글은 남긴다
    fails = post ? 0 : fails + 1;
    if (fails >= MAX_FAILS) {
      fs.writeFileSync(marker, '');
      throw new Blocked(`본문 ${i + 1}/${nos.length}건까지 처리하고 멈춤 -> ${out}`);
    }
    await dc.delay(DELAY);
  }
  console.log(`${nos.length}건 -> ${out}`);
}

const [cmd, ...args] = process.argv.slice(2);
const run = cmd === 'list' && args.length === 3 ? list : cmd === 'view' && args.length === 2 ? view : null;
if (!run) {
  console.error('사용법: fetch.cjs list <시작> <끝> <출력.tsv> | fetch.cjs view <no 목록> <출력.jsonl>');
  process.exit(1);
}
run(...args).catch((e) => {
  console.error(`${e instanceof Blocked ? '차단됨' : '실패'}: ${e.message}`);
  process.exit(e instanceof Blocked ? 3 : 1);
});
