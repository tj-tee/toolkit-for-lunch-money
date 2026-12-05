import React, { useEffect } from "react";

// Makes "Amount left to split" in Lunch Money's split dialog larger and
// bolder. A stylesheet, not inline styles: nothing to re-apply when the dialog
// re-renders, and Lunch Money keeps its own colours (the old version cleared
// the amount's class and forced it white, which vanished in light mode).
const CSS = `
  .split-amount-left { line-height: 1.6em; font-size: 1.3em; font-variant-numeric: tabular-nums; }
  .split-amount-left span { font-weight: 600; }
`;

const StyleRemainingAmount: React.FC = () => {
  useEffect(() => {
    const style = document.createElement("style");
    style.id = "toolkit-style-remaining-amount";
    style.textContent = CSS;
    document.head.appendChild(style);
    return () => style.remove();
  }, []);

  return null;
};

export default StyleRemainingAmount;
