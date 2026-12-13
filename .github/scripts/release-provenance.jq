.attestations[]
| select(.predicateType == "https://slsa.dev/provenance/v1")
| .bundle.dsseEnvelope.payload | @base64d | fromjson
| select(any(.subject[];
    .name == $subject and (.digest.sha512 | test("^[0-9a-f]{128}$"))
    and ($digest == "" or .digest.sha512 == $digest)))
| select(.predicate.runDetails.builder.id == "https://github.com/actions/runner/github-hosted")
| .predicate.buildDefinition
| select(.externalParameters.workflow == {
    repository: $repo, ref: "refs/heads/main", path: ".github/workflows/release.yml"
  })
| .resolvedDependencies[]
| select(.uri == ("git+" + $repo + "@refs/heads/main"))
| .digest.gitCommit
| select(test("^[0-9a-f]{40}$"))
