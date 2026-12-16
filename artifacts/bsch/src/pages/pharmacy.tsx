import { Pill } from "lucide-react";
import { ServiceRequestsPage } from "@/components/service-requests-page";

export default function Pharmacy() {
  return <ServiceRequestsPage type="pharmacy" icon={Pill} />;
}
