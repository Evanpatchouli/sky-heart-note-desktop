import { ConfigProvider } from "antd";
import zh_CN from "antd/lib/locale/zh_CN";
import styles from "./index.module.css";

const memberTheme = { token: { colorPrimary: "#355bc1", colorText: "#1d2a41" } };

export default function AppContainer({ children }: { children: React.ReactNode }) {
  return (
    <ConfigProvider locale={zh_CN} theme={memberTheme}>
      <div className={styles["app-container"]}>{children}</div>
    </ConfigProvider>
  );
}
