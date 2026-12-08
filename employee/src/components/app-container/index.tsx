import { ConfigProvider, type ThemeConfig } from "antd";
import zh_CN from "antd/lib/locale/zh_CN";
import { usePhoneWidth } from "@sky-club/common/mobile-navigation";
import styles from "./index.module.css";

const desktopTheme = { token: { colorPrimary: "#355bc1", colorText: "#1d2a41" } };
const phoneSizes = { controlHeightSM: 26, controlHeight: 32, controlHeightLG: 36 };
const phoneTheme: ThemeConfig = {
  token: { ...desktopTheme.token, ...phoneSizes },
  components: { Button: { paddingInline: 10, paddingInlineLG: 12 } },
};
const nativeControlSizes = `:root {
  --member-compact-control: ${phoneSizes.controlHeight}px;
  --member-action-height: ${phoneSizes.controlHeightLG}px;
}`;

export default function AppContainer({ children }: { children: React.ReactNode }) {
  const phone = usePhoneWidth();
  return (
    <ConfigProvider locale={zh_CN} theme={phone ? phoneTheme : desktopTheme}>
      {phone ? <style>{nativeControlSizes}</style> : null}
      <div className={styles["app-container"]}>{children}</div>
    </ConfigProvider>
  );
}
