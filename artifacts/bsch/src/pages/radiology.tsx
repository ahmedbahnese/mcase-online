import { Radiation } from "lucide-react";
import { ServiceRequestsPage } from "@/components/service-requests-page";

export default function Radiology() {
  return <ServiceRequestsPage type="radiology" icon={Radiation} />;
}
