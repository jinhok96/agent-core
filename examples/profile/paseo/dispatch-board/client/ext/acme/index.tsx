import type { PluginScreenProps, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { ScrollView, Text } from "react-native";
import { getTicket, listNews, ticketOf, ticketState } from "../../../shared/ext/acme/contracts";
import type { Extension, Linked } from "../../extension";
import { font, SPACE } from "../../ui";

/* 화면 확장 예시: 헤더 항목이 달린 화면, PR 옆에 보이는 티켓, 카드 배지. */

function NewsScreen({ theme }: PluginScreenProps) {
  const read = useRpc(listNews);
  const { data } = useQuery({ queryKey: ["acme", "news"], queryFn: () => read({}), refetchInterval: 10_000 });
  return (
    <ScrollView style={{ flex: 1, backgroundColor: theme.colors.surface0 }} contentContainerStyle={{ padding: SPACE[4], gap: SPACE[2] }}>
      {data?.news.map(({ at, text }, i) => (
        <Text key={i} style={{ color: theme.colors.foreground, fontSize: font(theme).body }}>
          {at.slice(11, 16)} {text}
        </Text>
      ))}
    </ScrollView>
  );
}

const NewsItem = ({ currentScreen, openScreen }: PluginSidebarItemProps) => (
  <SidebarRow id="acme-news" icon="Newspaper" label="소식" active={currentScreen?.screenId === "acme-news"} onPress={() => openScreen({ screenId: "acme-news" })} />
);

const stateOf = (data: unknown) => (ticketState.safeParse(data).data?.open === false ? "닫힘" : "열림");

function useTicket(agentId: string | null | undefined, key: string | null) {
  const read = useRpc(getTicket);
  return useQuery({ queryKey: ["acme", "ticket", agentId, key], queryFn: () => read({ agentId: agentId as string }), enabled: Boolean(agentId && key) }).data ?? null;
}

const ticket: Linked = {
  icon: "Ticket",
  keyOf: ticketOf,
  useData: useTicket,
  text: (key, data) => ({ short: key, title: `티켓 ${key} ${stateOf(data)}`, late: null }),
  Block: ({ theme, linkKey, data }) => (
    <Text style={{ color: theme.colors.foreground, fontSize: font(theme).body }}>
      티켓 {linkKey} {stateOf(data)}
    </Text>
  ),
};

const acme: Extension = {
  screens: [{ id: "acme-news", title: "소식", label: "소식", icon: "Newspaper", Screen: NewsScreen, Item: NewsItem, after: "projects" }],
  linked: ticket,
  CardBadge: ({ theme, card }) =>
    card.title.startsWith("[acme]") ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: font(theme).meta }}>Acme</Text> : null,
};
export default acme;
