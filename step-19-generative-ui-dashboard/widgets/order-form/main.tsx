import { OrderFormStart } from "../../src/shapes";
import { OrderForm } from "../library/order-form";
import { mount } from "../shared/widget";

mount({ name: "stockroom-order-form", schema: OrderFormStart, view: OrderForm });
