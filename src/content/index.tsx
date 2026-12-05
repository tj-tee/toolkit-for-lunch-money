import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { FeatureSettings } from "../types";
import { getFeatures, onFeaturesChanged } from "../utils/settings";

// Import all feature components
import AssignRemainingBalance from "./features/assignRemainingBalance";
import StyleRemainingAmount from "./features/styleRemainingAmount";

const App: React.FC = () => {
  const [features, setFeatures] = useState<Record<string, FeatureSettings> | null>(null);

  // Settings are read once and then followed through `chrome.storage.onChanged`,
  // so features never touch storage from their DOM observers.
  useEffect(() => {
    getFeatures().then(setFeatures);
    return onFeaturesChanged(setFeatures);
  }, []);

  if (!features) return null;

  return (
    <>
      {features["assignRemainingBalance"]?.enabled && <AssignRemainingBalance />}
      {features["styleRemainingAmount"]?.enabled && <StyleRemainingAmount />}
    </>
  );
};

// Create a container for our React app
const container = document.createElement("div");
container.id = "toolkit-for-lunchmoney-container";
document.body.appendChild(container);

// Render our React app
const root = createRoot(container);
root.render(<App />);
