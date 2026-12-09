import { outbound } from "./segment-outbound.ts";

const { data } = await outbound.insights.segmentSignals({
  campaign: "mailtool:acme:segments",
  max_values: 5,
  min_group_size: 3,
});

for (const field of data.fields) {
  for (const group of field.groups) {
    console.log(
      `${field.key}=${group.value}: ${group.leads} leads, ${group.replied} replied, ${group.positive} positive, ${group.wrongPerson} wrong person, ${group.leftCompany} left company`
    );
  }
}

for (const skipped of data.skippedFields) {
  console.log(`skipped ${skipped.key}: ${skipped.reason}`);
}

for (const group of data.lists?.groups ?? []) {
  console.log(`list ${group.name}: ${group.replied} of ${group.base} replied`);
}

console.log("totals:", data.totals);
