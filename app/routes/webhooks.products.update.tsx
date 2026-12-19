import type { ActionFunctionArgs } from "react-router";
import { handleProductWebhook } from "../lib/product-webhook.server";

export const action = (args: ActionFunctionArgs) => handleProductWebhook(args);
