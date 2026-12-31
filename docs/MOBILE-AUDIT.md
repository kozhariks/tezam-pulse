# Pulse Mobile Usability Audit

Optional report-only layer, not a redesign or general AI aesthetic score.
The app declares expected visible actionable controls at an actual business
screen. Capture real layout measurements over repeated mobile viewport
samples: horizontal overflow, missing or disabled expected controls,
controls not fully in viewport, small actual hit boxes, center hit
unconfirmed (e.g. overlay). No screenshot, text, URL, selector or personal
record is exported.

    import {captureMobileViewport,auditMobileUsability} from '@tezam/pulse/mobile-audit';

    const capture=captureMobileViewport({
      screenId:'catalog',profileId:'small-phone',sampleId:'s1',
      controls:[{alias:'buy',element:actualBuyButton}]
    });
    const report=auditMobileUsability({screens:repeatedCaptures,minSamples:3,minTouchPx:44});

Use actual element hit area rather than inner icon, comparable screen
state and viewport, and only controls expected to be visible and enabled at
that step. Intentional scroll lists or inactive/disabled controls should
not be nominated. Threshold 44 CSS px is configurable product policy,
not an accessibility certification. Center hit-test is a conservative
review signal; shadow DOM/scroll/sticky layers can require manual review.
The audit neither clicks nor changes the UI; it cannot judge every
usability defect.

Test:

    node bench/mobile-layout-browser.mjs <playwright-index> <chromium-exe>

Actual Chromium on an artificial 390px mobile fixture: 3 repeated captures
detected 51px horizontal overflow, a 25x25px actionable button and a
center hit unconfirmed under a deliberate covering element. Not a real
TEZAM measurement. Pair with Waste Audit speed/request/byte budgets and
the real business action replay to prioritize changes that users feel.
