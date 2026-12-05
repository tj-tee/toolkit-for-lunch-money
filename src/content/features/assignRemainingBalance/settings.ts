import { FeatureSettings, SettingSection } from "../../../types";

export const assignRemainingBalanceSettings: FeatureSettings = {
  id: "assignRemainingBalance",
  name: "Split helper",
  description:
    "In the split dialog, adds a ⚖ button to each split that makes it the rest of the total, and fills the last empty split with what's left when you leave an amount.",
  section: SettingSection.Transactions,
  enabled: true,
  default: true,
};
