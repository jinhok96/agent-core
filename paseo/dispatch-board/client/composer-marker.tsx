import { useComposer, type PluginComposer } from "@getpaseo/plugin/client";
import { useEffect, useId } from "react";
import { View } from "react-native";
import { COMPOSER_MARKER_PREFIX } from "./web";

/*
 * 작성창마다 보이지 않는 표식을 넣고, 표식 testID 로 그 작성창을 찾게 한다.
 * 분할 화면에서 포커스되지 않은 칸의 인용 알약·고른 글이 포커스된 칸이 아니라 자기 칸 작성창을 쓰게 하는 데 쓴다.
 */
const composers = new Map<string, PluginComposer>();

export function ComposerMarker() {
  const composer = useComposer();
  const key = useId();
  useEffect(() => {
    composers.set(key, composer);
    return () => {
      composers.delete(key);
    };
  }, [key, composer]);
  return <View testID={`${COMPOSER_MARKER_PREFIX}${key}`} style={{ display: "none" }} />;
}

export const composerByKey = (key: string) => composers.get(key);
