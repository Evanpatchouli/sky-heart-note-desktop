import { createContext, useContext, useEffect, type Dispatch, type SetStateAction } from "react";

export type MemberPageDescription = { scope: string; text: string | undefined };
export const MemberPageDescriptionContext = createContext<{
  scope: string;
  set: Dispatch<SetStateAction<MemberPageDescription | undefined>>;
} | undefined>(undefined);

export function useMemberPageDescription(text?: string) {
  const context = useContext(MemberPageDescriptionContext);
  useEffect(() => {
    if (!context) return;
    const description = { scope: context.scope, text };
    context.set(description);
    return () => context.set(current => current === description ? undefined : current);
  }, [context, text]);
}
