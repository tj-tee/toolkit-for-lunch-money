import { FeatureSettings, SettingSection } from "../../../types";

export const styleRemainingAmountSettings: FeatureSettings = {
  id: "styleRemainingAmount",
  name: "Bigger remaining amount",
  description: "Makes \"Amount left to split\" in the split dialog larger and bolder.",
  default: true,
  section: SettingSection.Transactions,
  enabled: true,
};
