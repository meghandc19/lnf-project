"use client";

import Image from "next/image";
import { useState, type FormEvent } from "react";
import { ITEM_CATEGORIES } from "@/lib/items/categories";

export type InventoryEntry = {
  id: string;
  name: string;
  category?: string | null;
  brand: string | null;
  model?: string | null;
  color: string | null;
  details?: string | null;
  privateIdentifier?: string | null;
  imageUrl?: string | null;
};

export default function InventoryManager({
  initialItems,
  canEdit,
}: {
  initialItems: InventoryEntry[];
  canEdit: boolean;
}) {
  const [items, setItems] = useState(initialItems);
  const [editing, setEditing] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [category, setCategory] = useState("");
  const [brand, setBrand] = useState("");
  const [model, setModel] = useState("");
  const [color, setColor] = useState("");
  const [details, setDetails] = useState("");
  const [privateIdentifier, setPrivateIdentifier] = useState("");
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [removeImage, setRemoveImage] = useState(false);

  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  function resetForm() {
    setEditing(null);
    setName("");
    setCategory("");
    setBrand("");
    setModel("");
    setColor("");
    setDetails("");
    setPrivateIdentifier("");
    setPhotoFile(null);
    setRemoveImage(false);
    setMessage("");
  }

  function startEdit(item: InventoryEntry) {
    setEditing(item.id);
    setName(item.name);
    setCategory(item.category ?? "");
    setBrand(item.brand ?? "");
    setModel(item.model ?? "");
    setColor(item.color ?? "");
    setDetails(item.details ?? "");
    setPrivateIdentifier(item.privateIdentifier ?? "");
    setPhotoFile(null);
    setRemoveImage(false);
    setMessage("");
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canEdit || busy) return;
    setBusy(true);
    setMessage("");
    try {
      const endpoint = editing
        ? `/api/account/inventory/${encodeURIComponent(editing)}`
        : "/api/account/inventory";
      const method = editing ? "PATCH" : "POST";

      let response: Response;
      if (photoFile || removeImage) {
        const form = new FormData();
        form.set("name", name);
        if (category) form.set("category", category);
        if (brand) form.set("brand", brand);
        if (model) form.set("model", model);
        if (color) form.set("color", color);
        if (details) form.set("details", details);
        if (privateIdentifier) form.set("privateIdentifier", privateIdentifier);
        if (photoFile) form.set("image", photoFile);
        if (removeImage) form.set("removeImage", "true");
        response = await fetch(endpoint, { method, body: form });
      } else {
        response = await fetch(endpoint, {
          method,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name,
            category: category || null,
            brand: brand || null,
            model: model || null,
            color: color || null,
            details: details || null,
            privateIdentifier: privateIdentifier || null,
          }),
        });
      }

      const result = await response.json();
      if (!response.ok) {
        setMessage(result.message ?? "Could not save this inventory item.");
        return;
      }
      if (editing) {
        setItems((current) => current.map((item) => (item.id === editing ? result.item : item)));
      } else {
        setItems((current) => [...current, result.item]);
      }
      resetForm();
    } catch {
      setMessage("Could not reach REVOK. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function remove(item: InventoryEntry) {
    if (!canEdit || busy || !window.confirm(`Remove ${item.name} from your inventory?`)) return;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(`/api/account/inventory/${encodeURIComponent(item.id)}`, {
        method: "DELETE",
      });
      const result = await response.json();
      if (!response.ok) {
        setMessage(result.message ?? "Could not remove this item.");
        return;
      }
      setItems((current) => current.filter((entry) => entry.id !== item.id));
      if (editing === item.id) resetForm();
    } catch {
      setMessage("Could not reach REVOK. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const editingItem = editing ? items.find((i) => i.id === editing) : null;

  return (
    <section className="profile-card inventory-card" aria-labelledby="inventory-title">
      <div className="inventory-heading">
        <div>
          <p className="eyebrow">Private to your account</p>
          <h2 id="inventory-title">My Personal Inventory</h2>
        </div>
        <span className="inventory-count">{items.length} / 10 items</span>
      </div>
      <p className="inventory-intro">
        Save belongings you own (phone, laptop, wallet, keys, headphones). If a matching found report is approved,
        REVOK notifies you privately — your serial numbers, photos, and full list stay hidden from others.
      </p>

      {items.length ? (
        <ul className="inventory-list">
          {items.map((item) => (
            <li className="inventory-row" key={item.id}>
              <div className="inventory-item-main">
                {item.imageUrl && (
                  <Image
                    className="inventory-thumb"
                    src={item.imageUrl}
                    width={52}
                    height={52}
                    alt={item.name}
                    unoptimized
                  />
                )}
                <div>
                  <strong>{item.name}</strong>
                  <span>
                    {[item.category, item.brand, item.model, item.color].filter(Boolean).join(" · ") ||
                      "No category, brand, or color added"}
                  </span>
                  {item.details && <small className="inventory-details-line">{item.details}</small>}
                  {item.privateIdentifier && (
                    <small className="inventory-private-id">
                      🔒 Private ID saved ({item.privateIdentifier.slice(0, 28)}
                      {item.privateIdentifier.length > 28 ? "…" : ""})
                    </small>
                  )}
                </div>
              </div>
              {canEdit && (
                <div className="inventory-actions">
                  <button className="button button-outline" type="button" onClick={() => startEdit(item)} disabled={busy}>
                    Edit
                  </button>
                  <button
                    className="button button-outline inventory-delete"
                    type="button"
                    onClick={() => void remove(item)}
                    disabled={busy}
                  >
                    Delete
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="inventory-empty">No personal belongings saved yet.</p>
      )}

      {canEdit && items.length < 10 && editing === null && (
        <button
          className="button button-outline inventory-add"
          type="button"
          onClick={() => {
            resetForm();
            setEditing("");
          }}
        >
          Add item to inventory
        </button>
      )}

      {canEdit && items.length >= 10 && editing === null && (
        <p className="inventory-limit">Your inventory is full (10/10). Delete an item to make room.</p>
      )}

      {canEdit && editing !== null && (
        <form className="inventory-form" onSubmit={save}>
          <h3>{editing ? "Edit inventory item" : "Add inventory item"}</h3>
          <div className="report-field-grid">
            <label className="auth-field">
              Item name *
              <input
                value={name}
                onChange={(event) => setName(event.target.value)}
                minLength={2}
                maxLength={100}
                placeholder="e.g. Mobile phone, Laptop, Wallet"
                required
              />
            </label>
            <label className="auth-field">
              Category <small>(optional)</small>
              <select value={category} onChange={(e) => setCategory(e.target.value)}>
                <option value="">Select category</option>
                {ITEM_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="report-field-grid">
            <label className="auth-field">
              Brand <small>(optional)</small>
              <input
                value={brand}
                onChange={(event) => setBrand(event.target.value)}
                maxLength={100}
                placeholder="e.g. Samsung, Apple, Wildcraft"
              />
            </label>
            <label className="auth-field">
              Model <small>(optional)</small>
              <input
                value={model}
                onChange={(event) => setModel(event.target.value)}
                maxLength={100}
                placeholder="e.g. Galaxy S23, AirPods Pro"
              />
            </label>
            <label className="auth-field">
              Color <small>(optional)</small>
              <input
                value={color}
                onChange={(event) => setColor(event.target.value)}
                maxLength={80}
                placeholder="e.g. Black"
              />
            </label>
          </div>

          <label className="auth-field">
            Distinguishing characteristics <small>(optional)</small>
            <textarea
              rows={2}
              value={details}
              onChange={(event) => setDetails(event.target.value)}
              maxLength={500}
              placeholder="Case design, sticker, engraving, keychain, noticeable marks"
            />
          </label>

          <label className="auth-field">
            Private serial / identifying detail <small>(optional, strictly private)</small>
            <input
              value={privateIdentifier}
              onChange={(event) => setPrivateIdentifier(event.target.value)}
              maxLength={200}
              placeholder="Serial number, last 4 digits, private owner marker (never shared)"
            />
          </label>

          <label className="auth-field">
            Photograph <small>(optional, private, max 3 MB)</small>
            <input
              type="file"
              accept="image/*"
              onChange={(e) => {
                setPhotoFile(e.target.files?.[0] ?? null);
                setRemoveImage(false);
              }}
            />
          </label>

          {editingItem?.imageUrl && !photoFile && (
            <label className="friend-alert-pref">
              <input
                type="checkbox"
                checked={removeImage}
                onChange={(e) => setRemoveImage(e.target.checked)}
              />
              <span>Remove current private photo</span>
            </label>
          )}

          {message && (
            <p className="auth-message" role="alert">
              {message}
            </p>
          )}

          <div className="button-row">
            <button className="button button-primary" type="submit" disabled={busy}>
              {busy ? "Saving…" : editing ? "Save changes" : "Add to inventory"}
            </button>
            <button className="button button-outline" type="button" onClick={resetForm} disabled={busy}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {!editing && message && (
        <p className="auth-message" role="alert">
          {message}
        </p>
      )}
    </section>
  );
}
