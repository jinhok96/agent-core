import { useComposers, useRpc, type PluginComposerPillItemProps } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef } from "react";
import { attachingFrom, sessionSource } from "../shared/contracts";
import { focusLost, onAttachButton } from "./web";

/*
 * 「다른 세션 첨부」 거들기. 그리는 것은 없다.
 * Paseo 는 고르는 창에 어느 작성창인지 넘기지 않으므로 + 를 누를 때 이 세션을 서버에 알려 목록에서 빼고(웹·데스크톱),
 * 그래도 자기 자신을 붙이면 뗀다. 고른 뒤에는 바로 글을 치도록 작성창에 포커스를 돌려준다.
 */
export function SessionAttachWatch({ agentId }: PluginComposerPillItemProps) {
  const [composer] = useComposers({ agentId });
  const [focused] = useComposers({ focused: true });
  const tell = useRpc(attachingFrom);
  const toast = useToast();
  const mine = composer !== undefined && composer === focused;
  useEffect(() => (mine ? onAttachButton(() => void tell({ agentId }).catch(() => {})) : undefined), [mine, agentId]);

  const attached = composer?.attachments.filter((a) => a.sourceId === sessionSource.id).map((a) => a.item.id) ?? [];
  const now = attached.join();
  const before = useRef(now);
  useEffect(() => {
    if (!composer || before.current === now) return;
    before.current = now;
    if (attached.includes(agentId)) {
      composer.removeAttachment({ sourceId: sessionSource.id, itemId: agentId });
      toast.show("지금 보고 있는 대화라 붙이지 않았습니다");
    }
    if (!mine) return;
    const timer = setTimeout(() => focusLost() && void composer.focus().catch(() => {}), 100);
    return () => clearTimeout(timer);
  }, [now]);
  return null;
}
