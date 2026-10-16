#!/usr/bin/env python3
"""Independent structural validation of the frozen customer-domain OpenAPI doc.

Not a full OpenAPI conformance scanner: it checks YAML parseability, $ref
resolution, the exact path set, absence of a /v1 prefix, query allowlists,
defaults, response status coverage, cache headers and envelope shape.
"""
import re
import sys

import yaml

PATH = sys.argv[1] if len(sys.argv) > 1 else "docs/customer-domain-api-contract.yaml"
raw = open(PATH, encoding="utf-8").read()
doc = yaml.safe_load(raw)

failures = []


def check(condition, message):
    if not condition:
        failures.append(message)


def resolve(node):
    while isinstance(node, dict) and "$ref" in node:
        target = doc
        for part in node["$ref"][2:].split("/"):
            target = target[part]
        node = target
    return node


# --- parse + resolve every $ref -------------------------------------------------
refs = re.findall(r"\$ref:\s*\"([^\"]+)\"", raw) + re.findall(r"\$ref:\s*'([^']+)'", raw)
for ref in refs:
    if not ref.startswith("#/"):
        failures.append(f"external ref not allowed: {ref}")
        continue
    node = doc
    for part in ref[2:].split("/"):
        if not isinstance(node, dict) or part not in node:
            failures.append(f"unresolved $ref: {ref}")
            break
        node = node[part]
check(len(refs) > 0, "no $ref found - validator is not exercising the document")

# --- exact path set, no /v1 -----------------------------------------------------
paths = sorted(doc["paths"])
expected = sorted([
    "/members", "/members/{memberId}",
    "/membership-plans", "/membership-plans/{planId}",
    "/memberships", "/memberships/{membershipId}",
])
check(paths == expected, f"path set mismatch: {paths}")
check(not any(p.startswith("/v1") for p in paths), "/v1 prefix found")

# --- every operation: header, cache headers, error coverage ---------------------
ops = 0
for path, item in doc["paths"].items():
    for method, op in item.items():
        if method == "parameters":
            continue
        ops += 1
        label = f"{method.upper()} {path}"
        headers = {resolve(p)["name"] for p in item.get("parameters", [])}
        check("X-Organization-Id" in headers, f"{label}: missing X-Organization-Id")
        responses = op["responses"]
        for code, response in responses.items():
            cache = (resolve(response).get("headers") or {}).get("Cache-Control")
            check(
                cache == {"schema": {"type": "string", "const": "private, no-store"}},
                f"{label} {code}: missing private, no-store header",
            )
            check("$ref" in response or "content" in response,
                  f"{label} {code}: no content schema")
        for required in ("400", "401", "403", "500", "503"):
            check(required in responses, f"{label}: missing {required}")
        if method == "post":
            check("201" in responses, f"{label}: missing 201")
        if method == "patch" or (method == "get" and "{" in path):
            check("404" in responses, f"{label}: missing 404")
        if method in ("post", "patch"):
            check("409" in responses, f"{label}: missing 409")
            check(op["requestBody"]["required"] is True,
                  f"{label}: requestBody not required")
check(ops == 12, f"expected 12 operations, found {ops}")

# --- query allowlists -----------------------------------------------------------
def params(path, method):
    return sorted(resolve(p)["name"] for p in doc["paths"][path][method].get("parameters", []))


check(params("/members", "get") == ["limit", "offset", "q", "siteId", "status"],
      f"member list query keys: {params('/members', 'get')}")
check(params("/membership-plans", "get") == ["isActive", "limit", "offset", "q"],
      f"plan list query keys: {params('/membership-plans', 'get')}")
check(params("/memberships", "get") == ["effectiveStatus", "include", "limit", "memberId", "offset", "siteId", "status"],
      f"membership list query keys: {params('/memberships', 'get')}")
membership_params = doc["paths"]["/memberships"]["get"]["parameters"]
include = next(resolve(item) for item in membership_params if resolve(item)["name"] == "include")
check(include["schema"] == {"type": "string", "enum": ["relations"]},
      "membership include must be an explicit relations opt-in")
relations = doc["components"]["schemas"]["MembershipWithRelations"]
check("member" in relations["required"] and "plan" in relations["required"],
      "expanded memberships require both relation summaries")
check("member" not in doc["components"]["schemas"]["Membership"]["properties"],
      "default membership contract must remain unchanged")
schemas = doc["components"]["schemas"]
check("validity" in schemas["MembershipRead"]["required"], "membership reads require validity")
check("validity" in schemas["MembershipWithRelations"]["required"], "expanded membership reads require validity")
check(schemas["EffectiveMembershipStatus"]["enum"] == ["scheduled", "active", "expired", "cancelled", "suspended"],
      "effective statuses must distinguish upcoming from stored status and exclude payment states")
check("validity" not in schemas["Membership"]["properties"], "mutation response must retain stored status only")
for mutation in ("CreateMembership", "PatchMembership"):
    check("validity" not in schemas[mutation]["properties"], f"{mutation} cannot accept derived validity")

# --- defaults and bounds --------------------------------------------------------
p = doc["components"]["parameters"]
check(p["Limit"]["schema"] == {"type": "integer", "minimum": 1, "maximum": 100, "default": 25},
      "limit default/bounds")
check(p["Offset"]["schema"] == {"type": "integer", "minimum": 0, "maximum": 100000, "default": 0},
      "offset default/bounds")
check(p["Organization"]["required"] is True, "organization header not required")
check(p["MemberSearch"]["name"] == "q" and p["PlanSearch"]["name"] == "q",
      "search parameters must be named q")
check(doc["components"]["schemas"]["SearchTerm"]["maxLength"] == 100,
      "search term maxLength must be 100")
check(doc["security"] == [{"SupabaseBearer": []}], "security scheme")

# --- envelope: hasMore, never total ---------------------------------------------
for name, item in doc["components"]["schemas"].items():
    if name.endswith("Page"):
        check(item.get("required") == ["items", "limit", "offset", "hasMore"],
              f"{name} required = {item.get('required')}")
        check("hasMore" in item["properties"], f"{name} missing hasMore")
        check("total" not in item["properties"], f"{name} still has total")
        check(item.get("additionalProperties") is False, f"{name} allows extra keys")
check(doc["components"]["schemas"]["HasMore"].get("type") == "boolean",
      "HasMore must be a boolean")

# --- UUID schema matches runtime ------------------------------------------------
compiled = re.compile(doc["components"]["schemas"]["Uuid"]["pattern"])
samples = {
    "aaaaaaaa-aaaa-1aaa-8aaa-aaaaaaaaaaaa": True,
    "aaaaaaaa-aaaa-8aaa-baaa-aaaaaaaaaaaa": True,
    "3F2504E0-4F89-41D3-9A0C-0305E82C3301": True,
    "aaaaaaaa-aaaa-0aaa-8aaa-aaaaaaaaaaaa": False,
    "aaaaaaaa-aaaa-9aaa-8aaa-aaaaaaaaaaaa": False,
    "aaaaaaaa-aaaa-4aaa-7aaa-aaaaaaaaaaaa": False,
    "aaaaaaaa-aaaa-4aaa-caaa-aaaaaaaaaaaa": False,
    "00000000000040008000000000000000": False,
    " aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa": False,
}
for value, want in samples.items():
    check((compiled.fullmatch(value) is not None) == want,
          f"UUID pattern disagrees with expectation on {value!r}")

# --- planId survives where it is valid ------------------------------------------
for name in ("Membership", "CreateMembership", "PatchMembership"):
    check("planId" in doc["components"]["schemas"][name]["properties"],
          f"{name} lost planId")

# --- error envelope --------------------------------------------------------------
err = doc["components"]["schemas"]["Error"]
check(err["required"] == ["statusCode", "error", "code", "message"], "error envelope shape")
check(err["properties"]["statusCode"]["enum"] == [400, 401, 403, 404, 409, 500, 503],
      "error status codes")

print(f"parsed {PATH}: {ops} operations, {len(refs)} internal refs, {len(paths)} paths")
if failures:
    print(f"\n{len(failures)} FAILURES:")
    for f in failures:
        print(f"  - {f}")
    sys.exit(1)
print("OpenAPI structural validation PASSED")
