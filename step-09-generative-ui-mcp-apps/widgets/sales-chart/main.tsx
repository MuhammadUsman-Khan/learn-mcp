import { SalesSummary } from "../../src/shapes";
import { mount } from "../shared/widget";
import { ChartView } from "./view";

mount({ name: "stockroom-sales-chart", schema: SalesSummary, view: ChartView });
