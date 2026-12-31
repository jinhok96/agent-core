import type { PluginClientContext, PluginComposerPillItemProps } from "@getpaseo/plugin/client";
import { useAgent, useRpc } from "@getpaseo/plugin/client";
import { ComposerPill } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { nativeInfo } from "../shared/contracts";

const DAY = 86_400_000;

/** 휴대폰 앱의 작성창 알약. 휴대폰에서는 탭이 숫자 뒤에 숨어 있어, 세션이 연 화면이 있으면 여기서 바로 연다. */
export function registerPhonePill(client: PluginClientContext) {
  function PhonePill({ agentId, workspaceId }: PluginComposerPillItemProps) {
    const fetchInfo = useRpc(nativeInfo);
    const status = useAgent(agentId, (a) => a.status);
    const [open, setOpen] = useState(false);
    useEffect(() => {
      let alive = true;
      fetchInfo({ workspaceId }).then(
        ({ page, tab }) => alive && setOpen(page ? Date.now() - page.at < DAY : !!tab && /^https?:/.test(tab)),
        () => {},
      );
      return () => {
        alive = false;
      };
    }, [fetchInfo, workspaceId, status]);
    if (!open) return null;
    return <ComposerPill icon="Globe" label="화면 보기" title="세션이 보고 있는 화면을 그림으로 보고, 눌러서 요청합니다" onPress={() => void client.workspaceLayout(workspaceId).open({ panelId: "browser", params: { agent: agentId } })} />;
  }
  return client.addComposerPillItem({ id: "phone-page", title: "화면 보기", Component: PhonePill });
}
