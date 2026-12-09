// No DOM here: the tests render this on its own.
import type { MyPlan } from "../../src/shapes";

export function PlanView({ data, open }: { data: MyPlan; open: (url: string) => void }) {
  const { upgrade } = data;
  const url = upgrade?.url;
  return (
    <>
      <h1>{data.plan ? `${data.plan} plan` : "Usage this month"}</h1>
      <progress value={data.used} max={data.limit} aria-label="Units used this month" />
      <p>
        {data.used} of {data.limit} units used, {data.left} left.
      </p>
      <p className="muted">The count starts again on {data.resetsOn} (UTC).</p>
      {upgrade && (
        <p>
          {upgrade.plan}: {upgrade.units} units a month for ${upgrade.usdPerMonth}.
        </p>
      )}
      {url && (
        <button type="button" onClick={() => open(url)}>
          Upgrade on Stripe
        </button>
      )}
    </>
  );
}
