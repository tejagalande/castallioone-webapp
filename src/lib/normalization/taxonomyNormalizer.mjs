import defaultTaxonomy from '../../data/aec-taxonomy.json' with { type: 'json' }

function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function normalizeText(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[–—]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
}

function containsPhrase(haystack, phrase) {
  const escaped = escapeRegex(phrase.toLowerCase())
  const pattern = new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i')
  return pattern.test(haystack)
}

/**
 * Adds a new role definition to a cloned taxonomy object without changing application code.
 */
export function addRoleToTaxonomy(baseTaxonomy, roleDefinition) {
  const cloned = structuredClone(baseTaxonomy || defaultTaxonomy)
  if (!roleDefinition?.id || !roleDefinition?.slug || !roleDefinition?.name || !roleDefinition?.primaryDiscipline) {
    throw new Error('Role definition requires id, slug, name, and primaryDiscipline')
  }
  const exists = cloned.roles.some(
    (r) => r.id === roleDefinition.id || r.slug === roleDefinition.slug
  )
  if (exists) {
    throw new Error(`Role "${roleDefinition.slug}" already exists in taxonomy`)
  }
  const disciplineExists = cloned.disciplines.some((d) => d.slug === roleDefinition.primaryDiscipline)
  if (!disciplineExists) {
    throw new Error(`Primary discipline "${roleDefinition.primaryDiscipline}" does not exist in taxonomy`)
  }
  cloned.roles.push({
    secondaryDisciplines: [],
    aliases: [roleDefinition.name.toLowerCase()],
    requiresAecContext: false,
    ...roleDefinition,
  })
  return cloned
}

/**
 * Creates a classifier instance bound to a specific (potentially extended) taxonomy version.
 */
export function createTaxonomyClassifier(taxonomy = defaultTaxonomy) {
  const disciplinesBySlug = new Map(taxonomy.disciplines.map((d) => [d.slug, d]))
  const rolesBySlug = new Map(taxonomy.roles.map((r) => [r.slug, r]))

  // Build sorted alias lookup (longest phrases first for highest specificity)
  const aliasEntries = []
  for (const role of taxonomy.roles) {
    const terms = Array.from(new Set([role.name.toLowerCase(), ...(role.aliases || []).map((a) => a.toLowerCase())]))
    for (const term of terms) {
      aliasEntries.push({ term, role })
    }
  }
  aliasEntries.sort((a, b) => b.term.length - a.term.length)

  function extractSeniority(titleRaw) {
    const title = normalizeText(titleRaw)
    if (!title) return null
    for (const level of taxonomy.seniorityLevels || []) {
      for (const pat of level.patterns || []) {
        const re = new RegExp(pat, 'i')
        if (re.test(title)) {
          return { id: level.id, name: level.name, slug: level.slug }
        }
      }
    }
    return null
  }

  function normalizeWorkArrangement(workTypeRaw, locationRaw = '') {
    const combined = normalizeText(`${workTypeRaw || ''} ${locationRaw || ''}`)
    for (const arr of taxonomy.workArrangements || []) {
      if (arr.aliases.some((a) => containsPhrase(combined, a))) {
        return {
          id: arr.id,
          label: arr.label,
          isFullyRemote: arr.id === 'work_remote',
        }
      }
    }
    return {
      id: 'work_onsite',
      label: 'On-site',
      isFullyRemote: false,
    }
  }

  function normalizeEmploymentTypes(employmentTypeRaw) {
    const list = Array.isArray(employmentTypeRaw)
      ? employmentTypeRaw
      : typeof employmentTypeRaw === 'string' && employmentTypeRaw.trim()
      ? employmentTypeRaw.split(/[,;/]+/)
      : []

    const matched = []
    const seen = new Set()

    for (const item of list) {
      const cleaned = normalizeText(item)
      if (!cleaned) continue
      for (const emp of taxonomy.employmentTypes || []) {
        if (emp.aliases.includes(cleaned) && !seen.has(emp.id)) {
          seen.add(emp.id)
          matched.push({ id: emp.id, label: emp.label, schemaValue: emp.schemaValue })
        }
      }
    }

    return matched
  }

  function detectSpecializations(title, description, technicalRequirements, category) {
    const fullText = normalizeText(`${title} ${description} ${technicalRequirements} ${category}`)
    const specs = []
    for (const spec of taxonomy.specializations || []) {
      if (spec.keywords.some((kw) => containsPhrase(fullText, kw))) {
        specs.push({ id: spec.id, name: spec.name, slug: spec.slug })
      }
    }
    return specs
  }

  function detectProjectContexts(title, description, projectType, category) {
    const fullText = normalizeText(`${title} ${description} ${projectType} ${category}`)
    const contexts = []
    for (const ctx of taxonomy.projectContexts || []) {
      if (ctx.keywords.some((kw) => containsPhrase(fullText, kw))) {
        contexts.push({ id: ctx.id, name: ctx.name })
      }
    }
    return contexts
  }

  function countSignals(text, signals) {
    let count = 0
    for (const signal of signals) {
      if (containsPhrase(text, signal)) count++
    }
    return count
  }

  /**
   * Classifies a job into discipline, canonical role, specializations, seniority,
   * project context, and industry-scope status.
   */
  function classifyJob(job) {
    const titleRaw = String(job.title || '').trim()
    const descriptionRaw = String(job.description || job.job_description || '').trim()
    const techRaw = String(job.technicalRequirements || job.technical_requirements || '').trim()
    const categoryRaw = String(job.category || '').trim()
    const projectTypeRaw = Array.isArray(job.projectTypes)
      ? job.projectTypes.join(' ')
      : String(job.projectType || job.project_type || '').trim()

    const titleNorm = normalizeText(titleRaw)
    const bodyNorm = normalizeText(`${descriptionRaw} ${techRaw} ${categoryRaw} ${projectTypeRaw}`)
    const fullNorm = `${titleNorm} ${bodyNorm}`.trim()

    const seniority = extractSeniority(titleRaw)
    const workArrangement = normalizeWorkArrangement(job.workType || job.work_type, job.location)
    const employmentTypes = normalizeEmploymentTypes(job.employmentTypes || job.employment_type)
    const aecSignalCount = countSignals(fullNorm, taxonomy.aecContextSignals || [])

    // 1. Check Non-AEC Exclusion Rules (IT Architect, Software PM, Battery BMS, Automotive, etc.)
    for (const rule of taxonomy.nonAecExclusionRules || []) {
      const titleHit = (rule.titlePatterns || []).some((p) => new RegExp(p, 'i').test(titleNorm))
      const nonAecSignalCount = countSignals(fullNorm, rule.softwareSignals || [])

      if (titleHit && (aecSignalCount === 0 || nonAecSignalCount > 0)) {
        return {
          taxonomyVersion: taxonomy.version,
          industryStatus: 'out_of_scope',
          needsReview: true,
          reviewReason: rule.reason,
          confidence: 0.95,
          originalTitle: titleRaw,
          primaryRole: null,
          secondaryRoles: [],
          primaryDiscipline: null,
          disciplines: [],
          specializations: [],
          seniority,
          projectContexts: [],
          workArrangement,
          employmentTypes,
        }
      }

      // Generic "Technical Architect", "Project Manager", "BMS Engineer", "Mechanical Engineer", "Electrical Engineer"
      // with strong software/automotive/battery signals and zero AEC signals
      if (nonAecSignalCount >= 2 && aecSignalCount === 0) {
        return {
          taxonomyVersion: taxonomy.version,
          industryStatus: 'out_of_scope',
          needsReview: true,
          reviewReason: rule.reason,
          confidence: 0.9,
          originalTitle: titleRaw,
          primaryRole: null,
          secondaryRoles: [],
          primaryDiscipline: null,
          disciplines: [],
          specializations: [],
          seniority,
          projectContexts: [],
          workArrangement,
          employmentTypes,
        }
      }
    }

    // 2. Special disambiguation for bare "BMS" or "Controls" without Building Automation context
    const hasBareBms = containsPhrase(titleNorm, 'bms') && !containsPhrase(fullNorm, 'building management') && !containsPhrase(fullNorm, 'building automation') && !containsPhrase(fullNorm, 'ibms')
    if (hasBareBms) {
      const buildingSignals = countSignals(fullNorm, ['hvac', 'bacnet', 'ddc', 'mep', 'chiller', 'ahu', 'building', 'construction', 'facility'])
      if (buildingSignals === 0) {
        return {
          taxonomyVersion: taxonomy.version,
          industryStatus: 'ambiguous',
          needsReview: true,
          reviewReason: 'ambiguous_abbreviation_bms_requires_context',
          confidence: 0.25,
          originalTitle: titleRaw,
          primaryRole: null,
          secondaryRoles: [],
          primaryDiscipline: null,
          disciplines: [],
          specializations: [],
          seniority,
          projectContexts: [],
          workArrangement,
          employmentTypes,
        }
      }
    }

    // 3. Special multidimensional rule: Discipline + BIM Engineer (e.g., "Senior Electrical BIM Engineer" -> Electrical Engineer + BIM specialization)
    let matchedPrimaryRole = null
    const matchedSecondaryRoles = []

    const disciplineBimPatterns = [
      { re: /\belectrical\s+bim\s+engineer\b/i, roleSlug: 'electrical-engineer', secondarySlug: 'bim-engineer' },
      { re: /\bmechanical\s+bim\s+engineer\b/i, roleSlug: 'mechanical-engineer', secondarySlug: 'bim-engineer' },
      { re: /\bstructural\s+bim\s+engineer\b/i, roleSlug: 'structural-engineer', secondarySlug: 'bim-engineer' },
      { re: /\bcivil\s+bim\s+engineer\b/i, roleSlug: 'civil-engineer', secondarySlug: 'bim-engineer' },
      { re: /\bplumbing\s+bim\s+engineer\b/i, roleSlug: 'plumbing-engineer', secondarySlug: 'bim-engineer' },
      { re: /\bhvac\s+bim\s+engineer\b/i, roleSlug: 'hvac-engineer', secondarySlug: 'bim-engineer' },
    ]
    for (const pat of disciplineBimPatterns) {
      if (pat.re.test(titleNorm)) {
        matchedPrimaryRole = rolesBySlug.get(pat.roleSlug) || null
        const sec = rolesBySlug.get(pat.secondarySlug)
        if (sec) matchedSecondaryRoles.push(sec)
        break
      }
    }

    // 4. Match canonical role from title (longest alias first)
    if (!matchedPrimaryRole) {
      const titleHits = []
      const seenRoleIds = new Set()
      for (const entry of aliasEntries) {
        if (containsPhrase(titleNorm, entry.term) && !seenRoleIds.has(entry.role.id)) {
          seenRoleIds.add(entry.role.id)
          titleHits.push(entry.role)
        }
      }

      if (titleHits.length > 0) {
        matchedPrimaryRole = titleHits[0]
        for (const extra of titleHits.slice(1)) {
          if (extra.id !== matchedPrimaryRole.id) {
            matchedSecondaryRoles.push(extra)
          }
        }
      }
    }

    // 5. Fallback: check explicit category if title didn't match directly
    if (!matchedPrimaryRole && categoryRaw) {
      for (const entry of aliasEntries) {
        if (containsPhrase(normalizeText(categoryRaw), entry.term)) {
          matchedPrimaryRole = entry.role
          break
        }
      }
    }

    if (!matchedPrimaryRole) {
      return {
        taxonomyVersion: taxonomy.version,
        industryStatus: aecSignalCount > 0 ? 'unmapped_role' : 'ambiguous',
        needsReview: true,
        reviewReason: 'unmapped_role_title',
        confidence: 0.2,
        originalTitle: titleRaw,
        primaryRole: null,
        secondaryRoles: [],
        primaryDiscipline: null,
        disciplines: [],
        specializations: detectSpecializations(titleRaw, descriptionRaw, techRaw, categoryRaw),
        seniority,
        projectContexts: detectProjectContexts(titleRaw, descriptionRaw, projectTypeRaw, categoryRaw),
        workArrangement,
        employmentTypes,
      }
    }

    // 6. Verify AEC context for roles that can exist outside AEC (e.g., generic "Project Manager", "Technical Architect", "Mechanical Engineer")
    if (matchedPrimaryRole.requiresAecContext) {
      const isBareGenericTitle =
        titleNorm === 'project manager' ||
        titleNorm === 'senior project manager' ||
        titleNorm === 'technical architect' ||
        titleNorm === 'controls engineer' ||
        titleNorm === 'bms engineer'

      // If bare generic title has no AEC signals in description/category/project_type -> flag for review!
      if (isBareGenericTitle && aecSignalCount === 0) {
        return {
          taxonomyVersion: taxonomy.version,
          industryStatus: 'ambiguous',
          needsReview: true,
          reviewReason: 'generic_title_missing_aec_context',
          confidence: 0.35,
          originalTitle: titleRaw,
          primaryRole: null,
          secondaryRoles: [],
          primaryDiscipline: null,
          disciplines: [],
          specializations: [],
          seniority,
          projectContexts: [],
          workArrangement,
          employmentTypes,
        }
      }
    }

    // 7. Compute disciplines (primary + secondary, deduplicated)
    const disciplineSlugs = new Set([matchedPrimaryRole.primaryDiscipline])
    for (const sd of matchedPrimaryRole.secondaryDisciplines || []) {
      disciplineSlugs.add(sd)
    }
    for (const secRole of matchedSecondaryRoles) {
      disciplineSlugs.add(secRole.primaryDiscipline)
    }

    // Add BIM specialization ONLY when job text/title supports it (never blindly for Architect!)
    const specializations = detectSpecializations(titleRaw, descriptionRaw, techRaw, categoryRaw)
    const projectContexts = detectProjectContexts(titleRaw, descriptionRaw, projectTypeRaw, categoryRaw)

    const primaryDiscipline = disciplinesBySlug.get(matchedPrimaryRole.primaryDiscipline) || null
    const disciplines = Array.from(disciplineSlugs)
      .map((s) => disciplinesBySlug.get(s))
      .filter(Boolean)
      .map((d) => ({ id: d.id, slug: d.slug, name: d.name, shortName: d.shortName }))

    return {
      taxonomyVersion: taxonomy.version,
      industryStatus: 'aec_confirmed',
      needsReview: false,
      reviewReason: null,
      confidence: 0.92,
      originalTitle: titleRaw,
      primaryRole: {
        id: matchedPrimaryRole.id,
        slug: matchedPrimaryRole.slug,
        name: matchedPrimaryRole.name,
      },
      secondaryRoles: matchedSecondaryRoles.slice(0, 2).map((r) => ({
        id: r.id,
        slug: r.slug,
        name: r.name,
      })),
      primaryDiscipline: primaryDiscipline
        ? {
            id: primaryDiscipline.id,
            slug: primaryDiscipline.slug,
            name: primaryDiscipline.name,
            shortName: primaryDiscipline.shortName,
          }
        : null,
      disciplines,
      specializations,
      seniority,
      projectContexts,
      workArrangement,
      employmentTypes,
    }
  }

  return {
    taxonomy,
    classifyJob,
    extractSeniority,
    normalizeWorkArrangement,
    normalizeEmploymentTypes,
    getDisciplineBySlug: (slug) => disciplinesBySlug.get(slug) || null,
    getRoleBySlug: (slug) => rolesBySlug.get(slug) || null,
    listDisciplines: () => taxonomy.disciplines,
    listRoles: () => taxonomy.roles,
  }
}

const DEFAULT_CLASSIFIER = createTaxonomyClassifier(defaultTaxonomy)

export function classifyJob(job) {
  return DEFAULT_CLASSIFIER.classifyJob(job)
}

export function getTaxonomy() {
  return defaultTaxonomy
}

export function getDisciplineBySlug(slug) {
  return DEFAULT_CLASSIFIER.getDisciplineBySlug(slug)
}

export function getRoleBySlug(slug) {
  return DEFAULT_CLASSIFIER.getRoleBySlug(slug)
}
