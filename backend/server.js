const express = require("express");
const cors = require("cors");
const { v4: uuidv4 } = require("uuid");

const app = express();
const PORT = 3000;

// Configurable processing delay in milliseconds
const PROCESSING_DELAY_MS = parseInt(
  process.env.PROCESSING_DELAY_MS ?? "3000",
  10,
);

app.use(cors());
app.use(express.json());

// Disable ETags so the browser never gets a 304
app.set("etag", false);

// --- In-memory store ---
let people = [
  {
    id: uuidv4(),
    firstName: "Alice",
    lastName: "Johnson",
    email: "alice.johnson@example.com",
    phone: "+1 555-0101",
    age: 32,
    occupation: "Software Engineer",
    city: "San Francisco",
  },
  {
    id: uuidv4(),
    firstName: "Bob",
    lastName: "Martinez",
    email: "bob.martinez@example.com",
    phone: "+1 555-0102",
    age: 45,
    occupation: "Product Manager",
    city: "New York",
  },
  {
    id: uuidv4(),
    firstName: "Clara",
    lastName: "Webb",
    email: "clara.webb@example.com",
    phone: "+1 555-0103",
    age: 28,
    occupation: "UX Designer",
    city: "Austin",
  },
];

// --- Pending operations log (for visibility) ---
function scheduleOperation(label, fn) {
  console.log(`[QUEUED]  ${label} — will execute in ${PROCESSING_DELAY_MS}ms`);
  setTimeout(() => {
    fn();
    console.log(`[DONE]    ${label}`);
  }, PROCESSING_DELAY_MS);
}

// --- Routes ---

// GET /people — returns current state immediately, never cached
app.get("/people", (req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(people);
});

// POST /people — accepts immediately, creates after delay
app.post("/people", (req, res) => {
  const { firstName, lastName, email, phone, age, occupation, city } = req.body;

  if (!firstName || !lastName || !email) {
    return res
      .status(400)
      .json({ error: "firstName, lastName, and email are required." });
  }

  const newPerson = {
    id: uuidv4(),
    firstName,
    lastName,
    email,
    phone: phone ?? "",
    age: age ?? null,
    occupation: occupation ?? "",
    city: city ?? "",
  };

  scheduleOperation(
    `CREATE person "${firstName} ${lastName}" (id: ${newPerson.id})`,
    () => {
      people.push(newPerson);
    },
  );

  // Return 202 Accepted with the anticipated record so the UI can optimistically update
  res
    .status(202)
    .json({ message: "Create request accepted.", person: newPerson });
});

// PUT /people/:id — accepts immediately, updates after delay
app.put("/people/:id", (req, res) => {
  const { id } = req.params;
  const updates = req.body;

  const exists = people.some((p) => p.id === id);
  if (!exists) {
    return res.status(404).json({ error: "Person not found." });
  }

  scheduleOperation(`UPDATE person id: ${id}`, () => {
    people = people.map((p) => (p.id === id ? { ...p, ...updates, id } : p));
  });

  res.status(202).json({ message: "Update request accepted.", id });
});

// DELETE /people/:id — accepts immediately, deletes after delay
app.delete("/people/:id", (req, res) => {
  const { id } = req.params;

  const exists = people.some((p) => p.id === id);
  if (!exists) {
    return res.status(404).json({ error: "Person not found." });
  }

  scheduleOperation(`DELETE person id: ${id}`, () => {
    people = people.filter((p) => p.id !== id);
  });

  res.status(202).json({ message: "Delete request accepted.", id });
});

// --- Start ---
app.listen(PORT, () => {
  console.log(`Mock backend running on http://localhost:${PORT}`);
  console.log(`Processing delay: ${PROCESSING_DELAY_MS}ms`);
});
